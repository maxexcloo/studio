package httpapi

import (
	"cmp"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// owners is Settings › Users' storage and usage columns: every account with its gallery, the
// bytes its files take and what it made over the last 30 days.
func (a API) owners(w http.ResponseWriter, r *http.Request, session auth.Session) {
	owners, err := a.DB.OwnerStats(r.Context(), session.Account.ID)
	if adminResult(w, err) {
		plugin.JSON(w, http.StatusOK, owners)
	}
}

// deleteGallery is an administrator's Delete Gallery: every item of the account and its files.
func (a API) deleteGallery(w http.ResponseWriter, r *http.Request, session auth.Session) {
	account, ok := plugin.PathID(w, r, "id", "account")
	if !ok {
		return
	}
	n, err := a.Media.DeleteGallery(r.Context(), session.Account.ID, account)
	if adminResult(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]int64{"removed": n})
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

// usageEvents counts interface actions while an administrator collects them (POST), and lets
// administrators read, switch and clear the counts; it never records who acted.
func (a API) usageEvents(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx := r.Context()
	var setting usageSetting
	if _, err := a.DB.Setting(ctx, "usage-events", &setting); !lookup(w, err) {
		return
	}
	switch r.Method {
	case http.MethodPost:
		var event store.UsageEvent
		if !plugin.Decode(w, r, &event) {
			return
		}
		choice, known := usageChoices[event.Action]
		if !known || !slices.Contains(choice.surfaces, event.Surface) || !slices.Contains(choice.outcomes, event.Outcome) ||
			!slices.Contains(choice.waits, event.Wait) {
			plugin.Problem(w, http.StatusBadRequest, "Invalid usage event")
			return
		}
		if setting.Enabled && !lookup(w, a.DB.RecordUsage(ctx, event, time.Now())) {
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodPut:
		if !plugin.Decode(w, r, &setting) || !adminResult(w, a.DB.SaveSetting(ctx, session.Account.ID, "usage-events", setting, nil)) {
			return
		}
	case http.MethodDelete:
		if !adminResult(w, a.DB.ClearUsage(ctx, session.Account.ID)) {
			return
		}
	}
	totals, err := a.DB.UsageTotals(ctx, session.Account.ID, time.Now())
	if adminResult(w, err) {
		plugin.JSON(w, http.StatusOK, struct {
			Enabled bool               `json:"enabled"`
			Days    int                `json:"days"`
			Totals  []store.UsageTotal `json:"totals"`
		}{setting.Enabled, store.UsageDays, totals})
	}
}

func (a API) workDefaults(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if r.Method == http.MethodPut {
		work := store.DefaultWork()
		if !plugin.Decode(w, r, &work) {
			return
		}
		if !work.Valid() {
			plugin.Problem(w, http.StatusBadRequest, store.ErrWorkDefaults.Error())
			return
		}
		if !adminResult(w, a.DB.SaveSetting(r.Context(), session.Account.ID, "work", work, nil)) {
			return
		}
	}
	work, version, err := a.DB.Work(r.Context())
	if !lookup(w, err) {
		return
	}
	if r.Method == http.MethodPut {
		// Every account reads Settings › Defaults.
		ids, err := a.DB.AccessRecipients(r.Context(), 0, "*")
		if err != nil {
			slog.Error("find access event recipients", "error", err)
		}
		for _, id := range ids {
			a.Events.Publish(id, "settings.work", store.SavedWork{Work: work, Version: version})
		}
	}
	plugin.JSON(w, http.StatusOK, work)
}

// failedItems is Settings › Workers › Delete Failed Items: failed and cancelled work by account,
// cleared for one account (`owner`) or every account.
func (a API) failedItems(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx := r.Context()
	if r.Method == http.MethodDelete {
		var owner *int64
		if raw := r.URL.Query().Get("owner"); raw != "" {
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || n <= 0 {
				plugin.Problem(w, http.StatusBadRequest, "Invalid account")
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
	slices.SortFunc(result.Owners, func(x, y owner) int { return cmp.Compare(x.AccountID, y.AccountID) })
	plugin.JSON(w, http.StatusOK, result)
}
