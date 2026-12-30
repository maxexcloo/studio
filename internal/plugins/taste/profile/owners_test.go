package profile

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestOnlyAdministratorsResetAnotherAccount(t *testing.T) {
	t.Parallel()
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/accounts/2/reset", nil)
	r.SetPathValue("id", "2")
	plugin.Handle((&Service{}).ResetOwner).Serve(w, r, accounts.Account{ID: 1, Role: accounts.User})
	if w.Code != http.StatusForbidden {
		t.Fatalf("an ordinary account reset another's taste: %d", w.Code)
	}
}
