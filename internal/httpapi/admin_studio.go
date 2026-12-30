package httpapi

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// owners is Administration › Users' storage and usage columns: every account with its gallery, the
// bytes its files take and what it made over the last 30 days.
func (a API) owners(ctx context.Context, account accounts.Account, _ plugin.None) ([]store.OwnerStats, error) {
	owners, err := a.DB.OwnerStats(ctx, account.ID)
	return owners, adminError(err)
}

type galleryDeleted struct {
	Removed int64 `json:"removed"`
}

// deleteGallery is an administrator's Delete Gallery: every item of the account and its files.
func (a API) deleteGallery(ctx context.Context, account accounts.Account, in plugin.AccountID) (galleryDeleted, error) {
	n, err := a.Media.DeleteGallery(ctx, account.ID, in.ID)
	return galleryDeleted{n}, adminError(err)
}

// accountWork is an account's own Settings › Models, which an administrator may set for them.
func (a API) accountWork(ctx context.Context, account accounts.Account, in plugin.AccountID) (store.AccountWork, error) {
	work, err := a.DB.AccountWork(ctx, account.ID, in.ID)
	return work, adminError(err)
}

type accountWorkForm struct {
	plugin.AccountID
	store.WorkOverrides
}

func (a API) setAccountWork(ctx context.Context, account accounts.Account, in accountWorkForm) (store.AccountWork, error) {
	prefs, err := a.DB.PatchAccountWork(ctx, account.ID, in.ID, in.WorkOverrides)
	if errors.Is(err, store.ErrPreferences) {
		return store.AccountWork{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return store.AccountWork{}, adminError(err)
	}
	store.PreferencesChanged.Publish(a.Events.Publish, in.ID, prefs)
	return a.accountWork(ctx, account, in.AccountID)
}

func (a API) workDefaults(ctx context.Context, account accounts.Account, _ plugin.None) (store.WorkDefaults, error) {
	work, _, err := a.DB.Work(ctx)
	if err != nil {
		return work, err
	}
	return a.DB.ShownWork(ctx, account, work)
}

// workForm is what Administration › Generation starts new work with; its models are
// Administration › Models' settings.
type workForm struct {
	ImageCount   int `json:"imageCount"`
	VideoSeconds int `json:"videoSeconds"`
}

func (a API) saveWorkDefaults(ctx context.Context, account accounts.Account, in workForm) (store.WorkDefaults, error) {
	form := store.WorkDefaults{ImageCount: in.ImageCount, VideoSeconds: in.VideoSeconds}
	if !form.Valid() {
		return store.WorkDefaults{}, plugin.ToolError{Message: store.ErrWorkDefaults.Error()}
	}
	err := a.DB.SaveWork(ctx, account, form, nil)
	if errors.Is(err, store.ErrStale) {
		return store.WorkDefaults{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return store.WorkDefaults{}, adminError(err)
	}
	work, version, err := a.DB.Work(ctx)
	if err != nil {
		return store.WorkDefaults{}, err
	}
	// Every account reads Settings › Models.
	if err := a.DB.PublishWork(ctx, a.Events.Publish, store.SavedWork{Work: work, Version: version}); err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	return a.DB.ShownWork(ctx, account, work)
}
