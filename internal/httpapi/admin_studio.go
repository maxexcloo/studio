package httpapi

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

// owners is Settings › Users' storage and usage columns: each account's gallery, the bytes its
// files take and what it made over the last 30 days.
func (a API) owners(w http.ResponseWriter, r *http.Request, session auth.Session) {
	stats, err := a.DB.OwnerStats(r.Context(), session.Account.ID, time.Now())
	if !adminResult(w, err) {
		return
	}
	owners := make([]store.OwnerStats, 0, len(stats))
	for _, owner := range stats {
		seen := map[string]bool{}
		for _, path := range owner.Paths {
			if !seen[path] {
				seen[path] = true
				owner.Bytes += a.Media.Size(path)
			}
		}
		owners = append(owners, *owner)
	}
	slices.SortFunc(owners, func(x, y store.OwnerStats) int { return int(x.AccountID - y.AccountID) })
	send(w, http.StatusOK, owners)
}

// deleteGallery is an administrator's Delete Gallery: every item of the account and its files.
func (a API) deleteGallery(w http.ResponseWriter, r *http.Request, session auth.Session) {
	account, ok := id(w, r)
	if !ok {
		return
	}
	n, err := a.Media.DeleteGallery(r.Context(), session.Account.ID, account)
	if adminResult(w, err) {
		a.Events.Publish(account, "gallery.deleted", map[string]int64{"removed": n})
		send(w, http.StatusOK, map[string]int64{"removed": n})
	}
}

var usageChoices = map[string]struct{ surfaces, outcomes, waits []string }{
	"suggestions-opened": {[]string{"animate", "composer", "draft", "dream", "viewer"}, []string{"ready", "unavailable"}, usageWaits},
	"suggestion-picked":  {[]string{"animate", "composer", "draft", "dream", "viewer"}, []string{"selected"}, []string{"none"}},
	"composer-submitted": {[]string{"composer", "iteration"}, []string{"accepted", "failed"}, usageWaits},
}

var usageWaits = []string{"under-1s", "1-to-5s", "5-to-15s", "15s-plus"}

type usageSetting struct {
	Enabled bool `json:"enabled"`
}

// usageStatistics counts interface actions while an administrator collects them; it never
// records who acted.
func (a API) usageStatistics(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx := r.Context()
	var setting usageSetting
	if !lookup(w, a.DB.Setting(ctx, "usage-statistics", &setting)) {
		return
	}
	switch r.Method {
	case http.MethodPost:
		var event store.UsageEvent
		if !decode(w, r, &event) {
			return
		}
		choice, known := usageChoices[event.Action]
		if !known || !slices.Contains(choice.surfaces, event.Surface) || !slices.Contains(choice.outcomes, event.Outcome) ||
			!slices.Contains(choice.waits, event.Wait) {
			problem(w, http.StatusBadRequest, "Invalid usage event")
			return
		}
		if setting.Enabled && !lookup(w, a.DB.RecordUsage(ctx, event, time.Now())) {
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodPut:
		if !decode(w, r, &setting) || !adminResult(w, a.DB.SaveSetting(ctx, session.Account.ID, "usage-statistics", setting)) {
			return
		}
	case http.MethodDelete:
		if !adminResult(w, a.DB.ClearUsage(ctx, session.Account.ID)) {
			return
		}
	}
	totals, err := a.DB.UsageTotals(ctx, session.Account.ID, time.Now())
	if adminResult(w, err) {
		send(w, http.StatusOK, struct {
			Enabled bool               `json:"enabled"`
			Days    int                `json:"days"`
			Totals  []store.UsageTotal `json:"totals"`
		}{setting.Enabled, store.UsageDays, totals})
	}
}

// WorkDefaults are Settings › Where Work Runs: each kind's default model, where Dream runs and
// the starting video length (0 for each model's own). Blank models leave the choice to the client.
type WorkDefaults struct {
	ImageModel        string `json:"imageModel"`
	VideoModel        string `json:"videoModel"`
	EditModel         string `json:"editModel"`
	TextModel         string `json:"textModel"`
	DreamImageBackend string `json:"dreamImageBackend"`
	DreamVideoBackend string `json:"dreamVideoBackend"`
	VideoSeconds      int    `json:"videoSeconds"`
}

func defaultWork() WorkDefaults {
	return WorkDefaults{DreamImageBackend: "local", DreamVideoBackend: "local"}
}

func (a API) workDefaults(w http.ResponseWriter, r *http.Request, session auth.Session) {
	work := defaultWork()
	if r.Method == http.MethodPut {
		if !decode(w, r, &work) {
			return
		}
		models := []string{work.ImageModel, work.VideoModel, work.EditModel, work.TextModel}
		if slices.ContainsFunc(models, func(m string) bool { return len(m) > 256 || strings.TrimSpace(m) != m }) ||
			!slices.Contains([]string{"local", "cloud"}, work.DreamImageBackend) || !slices.Contains([]string{"local", "cloud"}, work.DreamVideoBackend) ||
			!slices.Contains([]int{0, 5, 8, 10, 15}, work.VideoSeconds) {
			problem(w, http.StatusBadRequest, "Choose model IDs, local or cloud for Dream, and a video length of 0, 5, 8, 10 or 15 seconds")
			return
		}
		if !adminResult(w, a.DB.SaveSetting(r.Context(), session.Account.ID, "work", work)) {
			return
		}
		a.notifyAccess(r, "settings.work", 0, "*")
	} else if !lookup(w, a.DB.Setting(r.Context(), "work", &work)) {
		return
	}
	send(w, http.StatusOK, work)
}

// failedItems is Settings › Studio › Delete Failed Items: failed and cancelled work by account,
// cleared for one account (`owner`) or every account.
func (a API) failedItems(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx := r.Context()
	if r.Method == http.MethodDelete {
		var owner *int64
		if raw := r.URL.Query().Get("owner"); raw != "" {
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || n <= 0 {
				problem(w, http.StatusBadRequest, "Invalid account")
				return
			}
			owner = &n
		}
		cleared, err := a.DB.ClearFailed(ctx, session.Account.ID, owner)
		if !adminResult(w, err) {
			return
		}
		for account, n := range cleared {
			a.Events.Publish(account, "queue.cleared", map[string]int64{"cleared": n})
		}
	}
	counts, err := a.DB.FailedCounts(ctx, session.Account.ID)
	if !adminResult(w, err) {
		return
	}
	type owner struct {
		AccountID int64 `json:"accountId"`
		Count     int64 `json:"count"`
	}
	result := struct {
		Total  int64   `json:"total"`
		Owners []owner `json:"owners"`
	}{Owners: []owner{}}
	for account, n := range counts {
		result.Total += n
		result.Owners = append(result.Owners, owner{account, n})
	}
	slices.SortFunc(result.Owners, func(x, y owner) int { return int(x.AccountID - y.AccountID) })
	send(w, http.StatusOK, result)
}
