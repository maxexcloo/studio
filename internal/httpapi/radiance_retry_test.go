package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A Radiance still loading the model (503) gets the request again after its Retry-After, and a
// video Radiance forgot when it restarted (404) is submitted again.
func TestRadianceBusyAndRestartsAreRetried(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var images, polls, videos atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/images/generations" && images.Add(1) == 1:
			w.Header().Set("Retry-After", "1")
			http.Error(w, `{"error":{"message":"loading"}}`, http.StatusServiceUnavailable)
			return
		case r.Method == "POST" && r.URL.Path == "/v1/videos":
			videos.Add(1)
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/v1/videos/") && !strings.HasSuffix(r.URL.Path, "/content") && polls.Add(1) == 1:
			http.Error(w, `{"error":{"message":"not found"}}`, http.StatusNotFound)
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	madeImage(t, f, events)
	if images.Load() != 2 {
		t.Fatalf("image requests: %d, want a retry after the 503", images.Load())
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"video","model":"`+radiancefake.VideoModel+`","request":{"prompt":"a gum tree"}}`, nil, 202).Body.Close()
	doneResult(t, events)
	if videos.Load() != 2 {
		t.Fatalf("video submits: %d, want one more after the 404", videos.Load())
	}
}

// A failed load fails the job at once with its short reason, whether Radiance says it may pass
// (503) or not (500): sending it again would only evict the models in use to fail again. A 503
// while the model still loads is sent again (TestRadianceBusyAndRestartsAreRetried).
func TestRadianceLoadFailuresFailAtOnce(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var sent atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			sent.Add(1)
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	for prompt, reason := range map[string]string{"fixture:unsupported": "Not supported on this machine", "fixture:insufficient-memory": "Not enough memory right now"} {
		sent.Store(0)
		request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"`+prompt+`"}}`, nil, 202).Body.Close()
		// A job that can't run again is announced failed a second time, so match this job's prompt.
		failed := string(until(t, events, func(ev event) bool {
			return ev.kind == "job.failed" && strings.Contains(string(ev.data), prompt)
		}).data)
		if !strings.Contains(failed, reason) || sent.Load() != 1 {
			t.Fatalf("%s: %d requests, %s", prompt, sent.Load(), failed)
		}
	}
}
