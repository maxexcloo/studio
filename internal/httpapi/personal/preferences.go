package personal

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func (a API) preferences(ctx context.Context, account accounts.Account, _ plugin.None) (settings.Preferences, error) {
	return a.DB.Settings.Preferences(ctx, account.ID)
}

type preferencesEdit struct {
	settings.Preferences
	// ChatRead is taken and dropped: pages opened before Chat kept what was read still send it.
	ChatRead json.RawMessage `json:"chatRead,omitempty"`
}

func (a API) editPreferences(ctx context.Context, account accounts.Account, in preferencesEdit) (settings.Preferences, error) {
	prefs, err := a.DB.Settings.PatchPreferences(ctx, account.ID, in.Preferences)
	if errors.Is(err, settings.ErrPreferences) || errors.Is(err, settings.ErrPresetHidden) {
		return settings.Preferences{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return settings.Preferences{}, err
	}
	if changed := prefs.Only(in.Preferences); changed != (settings.Preferences{}) {
		settings.PreferencesPatched.Publish(a.Events.Publish, account.ID, changed)
	}
	return prefs, nil
}

func (a API) resetPreferences(ctx context.Context, account accounts.Account, _ plugin.None) (settings.Preferences, error) {
	prefs, err := a.DB.Settings.ResetPreferences(ctx, account.ID)
	if err != nil {
		return settings.Preferences{}, err
	}
	settings.PreferencesChanged.Publish(a.Events.Publish, account.ID, prefs)
	return prefs, nil
}

func (a API) workDefaults(ctx context.Context, account accounts.Account, _ plugin.None) (settings.WorkDefaults, error) {
	work, _, err := a.DB.Settings.Work(ctx)
	if err != nil {
		return work, err
	}
	return a.DB.Settings.ShownWork(ctx, account, work)
}
