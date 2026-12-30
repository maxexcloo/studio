package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Pausing a Radiance service keeps its waiting work queued, shows on Status and lasts until resumed.
func TestPausedServiceHoldsItsWork(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "POST", "/api/admin/services/images/pause", "", nil, 204).Body.Close()
	apitest.Request(t, f, "POST", "/api/admin/services/cloud/pause", "", nil, 404).Body.Close()
	services := apitest.ReadJSON[[]struct {
		ID     string
		Paused bool
	}](t, apitest.Request(t, f, "GET", "/api/services/status", "", nil, 200))
	for _, s := range services {
		if s.Paused != (s.ID == "images") {
			t.Fatalf("service pause shown wrong: %+v", services)
		}
	}
	// The fixture refuses this prompt, so the job fails once it is sent.
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture:fail"}}`, radiancefake.ImageModel), nil, 202))
	if job = apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", job.ID), "", nil, 200)); job.Status != "queued" {
		t.Fatalf("a paused service's job was sent: %+v", job)
	}
	apitest.Request(t, f, "POST", "/api/admin/services/images/resume", "", nil, 204).Body.Close()
	apitest.Until(t, events, func(e apitest.Event) bool {
		return e.Kind == "job.failed" && apitest.ReadJSONBytes[jobs.Job](t, e.Data).ID == job.ID
	})
}
