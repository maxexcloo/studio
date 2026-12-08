package plugin

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestUpstreamAnswersAnUnreachableRadiance424(t *testing.T) {
	dead := httptest.NewServer(nil)
	dead.Close()
	_, err := radiance.New(dead.URL, "").Models(t.Context())
	w := httptest.NewRecorder()
	Upstream(w, err)
	if w.Code != http.StatusFailedDependency {
		t.Fatalf("an unreachable Radiance answered %d, want 424", w.Code)
	}
}
