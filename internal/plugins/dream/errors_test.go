package dream

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func TestModelAccessIsForbidden(t *testing.T) {
	t.Parallel()
	w := httptest.NewRecorder()
	if plugin.Respond(w, store.ErrModelAccess, notFound) || w.Code != 403 {
		t.Fatalf("model access answered %d", w.Code)
	}
}
