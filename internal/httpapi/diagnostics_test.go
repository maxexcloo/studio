package httpapi_test

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Copy Diagnostics says whether Radiance answers and which build it runs, with its fleet for an administrator.
func TestDiagnosticsReportRadiance(t *testing.T) {
	t.Parallel()
	type diagnostics struct {
		Radiance struct {
			Reachable bool
			Version   string
			Models    []struct{ ID string }
		}
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	up := apitest.ReadJSON[diagnostics](t, apitest.Request(t, apitest.Studio(t, t.TempDir(), upstream.URL), "GET", "/api/diagnostics", "", nil, 200))
	if !up.Radiance.Reachable || up.Radiance.Version != "fake" || len(up.Radiance.Models) == 0 {
		t.Fatalf("a running Radiance reported as %+v", up.Radiance)
	}
	down := apitest.ReadJSON[diagnostics](t, apitest.Request(t, apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1"), "GET", "/api/diagnostics", "", nil, 200))
	if down.Radiance.Reachable || down.Radiance.Version != "" {
		t.Fatalf("an unreachable Radiance reported as %+v", down.Radiance)
	}
}
