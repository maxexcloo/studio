package activity_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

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

// Stopping a Radiance service stops its running work, for an administrator alone.
func TestOnlyAdministratorsStopAService(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture:wait to be stopped"}}`, radiancefake.ImageModel), nil, 202))
	for deadline := time.Now().Add(5 * time.Second); !f.Queue.Sent(job.ID); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the job never ran")
		}
	}

	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	apitest.Request(t, f, "POST", "/api/admin/services/images/stop", "", nil, 403).Body.Close()
	if now := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", job.ID), "", nil, 200)); now.Status == "cancelled" || !f.Queue.Sent(job.ID) {
		t.Fatalf("a user's refused stop left the job %s", now.Status)
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='administrator' WHERE id=1")
	if stopped := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", "/api/admin/services/images/stop", "", nil, 200)); len(stopped) != 1 || stopped[0].ID != job.ID {
		t.Fatalf("an administrator stopped %+v", stopped)
	}
	apitest.EventOf(t, events, "job.cancelled")
}

func TestServicesStatusCountsParkedModels(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"data":[{"id":"a","state":"parked","capabilities":{"image_generation":true}},{"id":"b","state":"resident","capabilities":{"image_generation":true}}]}`)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	rows := apitest.ReadJSON[[]struct{ Models, Resident, Parked int }](t, apitest.Request(t, f, "GET", "/api/services/status", "", nil, 200))
	if rows[0].Models != 2 || rows[0].Resident != 1 || rows[0].Parked != 1 {
		t.Fatalf("images: %+v", rows[0])
	}
}
