package httpapi

import (
	"context"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// setupKey is the runtime setting that says an administrator has been through the setup steps, or
// that Studio was in use before it had them.
const setupKey = "setup"

// needsSetup reports whether the web app should open the setup steps for this account.
func (a API) needsSetup(ctx context.Context, account accounts.Account) (bool, error) {
	if a.Settings == nil || account.Role != accounts.Administrator {
		return false, nil
	}
	done := false
	_, err := a.DB.Settings.Setting(ctx, setupKey, &done)
	return !done, err
}

// finishSetup keeps the setup steps from opening by themselves again.
func (a API) finishSetup(ctx context.Context, account accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, core.AdminError(a.DB.Settings.SaveSetting(ctx, account.ID, setupKey, true, nil))
}
