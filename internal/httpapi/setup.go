package httpapi

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

// setupKey is the runtime setting that says an administrator has been through the setup steps, or
// that Studio was in use before it had them.
const setupKey = "setup"

// needsSetup reports whether the web app should open the setup steps for this account.
func (a API) needsSetup(r *http.Request, account store.Account) (bool, error) {
	if a.Settings == nil || account.Role != store.Administrator {
		return false, nil
	}
	done := false
	_, err := a.DB.Setting(r.Context(), setupKey, &done)
	return !done, err
}

// finishSetup keeps the setup steps from opening by themselves again.
func (a API) finishSetup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if adminResult(w, a.DB.SaveSetting(r.Context(), session.Account.ID, setupKey, true, nil)) {
		w.WriteHeader(http.StatusNoContent)
	}
}
