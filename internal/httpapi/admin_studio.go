package httpapi

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// owners is Administration › Users' storage and usage columns: every account with its gallery, the
// bytes its files take and what it made over the last 30 days.
func (a API) owners(ctx context.Context, account store.Account, _ plugin.None) ([]store.OwnerStats, error) {
	owners, err := a.DB.OwnerStats(ctx, account.ID)
	return owners, adminError(err)
}

type galleryDeleted struct {
	Removed int64 `json:"removed"`
}

// deleteGallery is an administrator's Delete Gallery: every item of the account and its files.
func (a API) deleteGallery(ctx context.Context, account store.Account, in plugin.AccountID) (galleryDeleted, error) {
	n, err := a.Media.DeleteGallery(ctx, account.ID, in.ID)
	return galleryDeleted{n}, adminError(err)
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
	store.PreferencesChanged.Publish(a.Events.Publish, in.ID, prefs)
	return prefs.WorkOverrides, nil
}

func (a API) workDefaults(ctx context.Context, _ store.Account, _ plugin.None) (store.WorkDefaults, error) {
	work, _, err := a.DB.Work(ctx)
	return work, err
}

func (a API) saveWorkDefaults(ctx context.Context, account store.Account, in store.WorkDefaults) (store.WorkDefaults, error) {
	if !in.Valid() || !in.Shared() {
		return store.WorkDefaults{}, plugin.ToolError{Message: store.ErrWorkDefaults.Error()}
	}
	if err := a.DB.SaveSetting(ctx, account.ID, "work", in, nil); err != nil {
		return store.WorkDefaults{}, adminError(err)
	}
	work, version, err := a.DB.Work(ctx)
	if err != nil {
		return store.WorkDefaults{}, err
	}
	// Every account reads Settings › Models.
	ids, err := a.DB.AccessRecipients(ctx, 0, "*")
	if err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	for _, id := range ids {
		store.WorkSaved.Publish(a.Events.Publish, id, store.SavedWork{Work: work, Version: version})
	}
	return work, nil
}
