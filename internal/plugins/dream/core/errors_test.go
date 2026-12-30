package core

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestModelAccessIsForbidden(t *testing.T) {
	t.Parallel()
	w := httptest.NewRecorder()
	if plugin.Respond(w, accounts.ErrModelAccess, NotFound) || w.Code != 403 {
		t.Fatalf("model access answered %d", w.Code)
	}
}
