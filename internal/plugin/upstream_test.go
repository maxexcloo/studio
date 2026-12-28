package plugin

import (
	"net/http"
	"net/http/httptest"
	"strings"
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

func TestUpstreamSanitisesRawErrors(t *testing.T) {
	for _, tc := range []struct {
		name      string
		err       error
		status    int
		want      string
		forbidden string
	}{
		{"safe 400", &radiance.HTTPError{Status: 400, Message: "size must be a multiple of 8"}, 400, "size must be a multiple of 8", ""},
		{"path in 400", &radiance.HTTPError{Status: 400, Message: "cannot read /srv/models/a.safetensors"}, 400, "Radiance refused the request", "/srv/models"},
		{"load failure 503", &radiance.HTTPError{Status: 503, Code: "insufficient_memory", Message: "oom at /srv/engine.py"}, 503, "Not enough memory right now", "/srv/engine.py"},
		{"ip in 503", &radiance.HTTPError{Status: 503, Message: "upstream 10.0.0.5:8080 refused"}, 503, "Radiance is temporarily unavailable", "10.0.0.5"},
		{"made way in a stream", &radiance.StreamError{Code: "server_overloaded", Message: "this model is stopping or leaving its cards; send the request again"}, 503, radiance.MadeWayReason, "cards"},
		{"raw 500", &radiance.HTTPError{Status: 500, Message: "open /srv/models/a.bin: no such file"}, 502, "Radiance could not complete the request", "/srv/models"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			Upstream(w, tc.err)
			body := w.Body.String()
			if w.Code != tc.status || !strings.Contains(body, tc.want) || (tc.forbidden != "" && strings.Contains(body, tc.forbidden)) {
				t.Fatalf("Upstream(%v) = %d %s", tc.err, w.Code, body)
			}
		})
	}
}
