package httpapi

import (
	"cmp"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strconv"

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

// accountWork is an account's own Settings › Defaults, which an administrator may set for them.
func (a API) accountWork(w http.ResponseWriter, r *http.Request, session auth.Session) {
	account, ok := plugin.PathID(w, r, "id", "account")
	if !ok {
		return
	}
	var work store.WorkOverrides
	var err error
	if r.Method == http.MethodGet {
		work, err = a.DB.AccountWork(r.Context(), session.Account.ID, account)
	} else {
		var form store.WorkOverrides
		if !plugin.Decode(w, r, &form) {
			return
		}
		var prefs store.Preferences
		if prefs, err = a.DB.PatchAccountWork(r.Context(), session.Account.ID, account, form); errors.Is(err, store.ErrPreferences) {
			plugin.Problem(w, http.StatusBadRequest, err.Error())
			return
		}
		work = prefs.WorkOverrides
		if err == nil {
			a.Events.Publish(account, "preferences.changed", prefs)
		}
	}
	if adminResult(w, err) {
		plugin.JSON(w, http.StatusOK, work)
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
