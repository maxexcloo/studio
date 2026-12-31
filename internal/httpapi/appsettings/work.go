package appsettings

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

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
