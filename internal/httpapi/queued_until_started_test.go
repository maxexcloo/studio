package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestAnImageJobStaysQueuedUntilRadianceStartsIt(t *testing.T) {
	fake := radiancefake.New()
	arrived, release := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			// Radiance holds the request in its own queue before its first event.
			close(arrived)
			<-release
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202))
	<-arrived
	if waiting := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d", job.ID), "", nil, 200)); waiting.Status != "queued" {
		t.Fatalf("a job Radiance hasn't started yet is %s", waiting.Status)
	}
	close(release)
	apitest.EventOf(t, events, "job.done")
}
