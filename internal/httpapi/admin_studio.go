package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// owners is Administration › Users' storage and usage columns: every account with its gallery, the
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

// accountWork is an account's own Settings › Models, which an administrator may set for them.
func (a API) accountWork(ctx context.Context, account store.Account, in plugin.AccountID) (store.WorkOverrides, error) {
	work, err := a.DB.AccountWork(ctx, account.ID, in.ID)
	return work, adminError(err)
}

type accountWorkForm struct {
	plugin.AccountID
	store.WorkOverrides
}

func (a API) setAccountWork(ctx context.Context, account store.Account, in accountWorkForm) (store.WorkOverrides, error) {
	prefs, err := a.DB.PatchAccountWork(ctx, account.ID, in.ID, in.WorkOverrides)
	if errors.Is(err, store.ErrPreferences) {
		return store.WorkOverrides{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return store.WorkOverrides{}, adminError(err)
	}
	a.Events.Publish(in.ID, "preferences.changed", prefs)
	return prefs.WorkOverrides, nil
}

func (a API) workDefaults(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if r.Method == http.MethodPut {
		var work store.WorkDefaults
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
		// Every account reads Settings › Models.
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
