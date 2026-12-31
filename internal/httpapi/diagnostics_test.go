package httpapi_test

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Copy Diagnostics says whether Radiance answers and which build it runs, with its fleet and
// Studio's memory for an administrator alone.
func TestDiagnosticsReportRadiance(t *testing.T) {
	t.Parallel()
	type diagnostics struct {
		HeapBytes uint64
		Radiance  struct {
			Reachable     bool
			Version       string
			Cards, Models []json.RawMessage
		}
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	up := apitest.ReadJSON[diagnostics](t, apitest.Request(t, f, "GET", "/api/diagnostics", "", nil, 200))
	if !up.Radiance.Reachable || up.Radiance.Version != "fake" || len(up.Radiance.Models) == 0 || len(up.Radiance.Cards) == 0 || up.HeapBytes == 0 {
		t.Fatalf("a running Radiance reported to an administrator as %+v", up)
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	up = apitest.ReadJSON[diagnostics](t, apitest.Request(t, f, "GET", "/api/diagnostics", "", nil, 200))
	if !up.Radiance.Reachable || up.Radiance.Version != "fake" || up.Radiance.Models != nil || up.Radiance.Cards != nil || up.HeapBytes != 0 {
		t.Fatalf("a running Radiance reported to a user as %+v", up)
	}
	down := apitest.ReadJSON[diagnostics](t, apitest.Request(t, apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1"), "GET", "/api/diagnostics", "", nil, 200))
	if down.Radiance.Reachable || down.Radiance.Version != "" {
		t.Fatalf("an unreachable Radiance reported as %+v", down.Radiance)
	}
}
