package httpapi

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// owners is Administration › Users' storage and usage columns: every account with its gallery, the
// bytes its files take and what it made over the last 30 days.
func (a API) owners(ctx context.Context, account accounts.Account, _ plugin.None) ([]statistics.OwnerStats, error) {
	owners, err := a.DB.Statistics.OwnerStats(ctx, account.ID)
	return owners, core.AdminError(err)
}

type galleryDeleted struct {
	Removed int64 `json:"removed"`
}

// deleteGallery is an administrator's Delete Gallery: every item of the account and its files.
func (a API) deleteGallery(ctx context.Context, account accounts.Account, in plugin.AccountID) (galleryDeleted, error) {
	n, err := a.Media.DeleteGallery(ctx, account.ID, in.ID)
	return galleryDeleted{n}, core.AdminError(err)
}

// accountWork is an account's own Settings › Models, which an administrator may set for them.
func (a API) accountWork(ctx context.Context, account accounts.Account, in plugin.AccountID) (settings.AccountWork, error) {
	work, err := a.DB.Settings.AccountWork(ctx, account.ID, in.ID)
	return work, core.AdminError(err)
}

type accountWorkForm struct {
	plugin.AccountID
	settings.WorkOverrides
}

func (a API) setAccountWork(ctx context.Context, account accounts.Account, in accountWorkForm) (settings.AccountWork, error) {
	prefs, err := a.DB.Settings.PatchAccountWork(ctx, account.ID, in.ID, in.WorkOverrides)
	if errors.Is(err, settings.ErrPreferences) {
		return settings.AccountWork{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return settings.AccountWork{}, core.AdminError(err)
	}
	settings.PreferencesChanged.Publish(a.Events.Publish, in.ID, prefs)
	return a.accountWork(ctx, account, in.AccountID)
}

func (a API) workDefaults(ctx context.Context, account accounts.Account, _ plugin.None) (settings.WorkDefaults, error) {
	work, _, err := a.DB.Settings.Work(ctx)
	if err != nil {
		return work, err
	}
	return a.DB.Settings.ShownWork(ctx, account, work)
}

// workForm is what Administration › Generation starts new work with; its models are
// Administration › Models' settings.
type workForm struct {
	ImageCount   int `json:"imageCount"`
	VideoSeconds int `json:"videoSeconds"`
}

func (a API) saveWorkDefaults(ctx context.Context, account accounts.Account, in workForm) (settings.WorkDefaults, error) {
	form := settings.WorkDefaults{ImageCount: in.ImageCount, VideoSeconds: in.VideoSeconds}
	if !form.Valid() {
		return settings.WorkDefaults{}, plugin.ToolError{Message: settings.ErrWorkDefaults.Error()}
	}
	err := a.DB.Settings.SaveWork(ctx, account, form, nil)
	if errors.Is(err, settings.ErrStale) {
		return settings.WorkDefaults{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return settings.WorkDefaults{}, core.AdminError(err)
	}
	work, version, err := a.DB.Settings.Work(ctx)
	if err != nil {
		return settings.WorkDefaults{}, err
	}
	// Every account reads Settings › Models.
	if err := a.DB.Settings.PublishWork(ctx, a.Events.Publish, settings.SavedWork{Work: work, Version: version}); err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	return a.DB.Settings.ShownWork(ctx, account, work)
}
