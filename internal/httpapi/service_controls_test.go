package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// Pausing a Radiance service keeps its waiting work queued, shows on Status and lasts until resumed.
func TestPausedServiceHoldsItsWork(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")

	request(t, f, "POST", "/api/admin/services/images/pause", "", nil, 204).Body.Close()
	request(t, f, "POST", "/api/admin/services/cloud/pause", "", nil, 404).Body.Close()
	services := readJSON[[]struct {
		ID     string
		Paused bool
	}](t, request(t, f, "GET", "/api/services/status", "", nil, 200))
	for _, s := range services {
		if s.Paused != (s.ID == "images") {
			t.Fatalf("service pause shown wrong: %+v", services)
		}
	}
	// The fixture refuses this prompt, so the job fails once it is sent.
	job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture:fail"}}`, radiancefake.ImageModel), nil, 202))
	if job = readJSON[store.Job](t, request(t, f, "GET", fmt.Sprint("/api/jobs/", job.ID), "", nil, 200)); job.Status != "queued" {
		t.Fatalf("a paused service's job was sent: %+v", job)
	}
	request(t, f, "POST", "/api/admin/services/images/resume", "", nil, 204).Body.Close()
	until(t, events, func(e event) bool {
		return e.kind == "job.failed" && readJSONBytes[store.Job](t, e.data).ID == job.ID
	})
}
