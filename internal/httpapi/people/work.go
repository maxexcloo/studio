package people

import (
	"context"
	"errors"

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

// AccountWork is an account's own Settings › Models, which an administrator may set for them.
func (a API) AccountWork(ctx context.Context, account accounts.Account, in plugin.AccountID) (settings.AccountWork, error) {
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
	return a.AccountWork(ctx, account, in.AccountID)
}
