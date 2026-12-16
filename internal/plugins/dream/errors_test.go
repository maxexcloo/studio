package dream

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestModelAccessIsForbidden(t *testing.T) {
	t.Parallel()
	w := httptest.NewRecorder()
	if replyError(w, store.ErrModelAccess) || w.Code != 403 {
		t.Fatalf("model access answered %d", w.Code)
	}
}
