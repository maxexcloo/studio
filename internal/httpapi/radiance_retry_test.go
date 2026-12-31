package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A Radiance still loading the model or out of memory (503) gets the request again after its
// Retry-After, and a video Radiance forgot when it restarted (404) is submitted again.
func TestRadianceBusyAndRestartsAreRetried(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var images, polls, videos atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/images/generations" && images.Add(1) == 1:
			w.Header().Set("Retry-After", "1")
			http.Error(w, `{"error":{"message":"model 'image' is loading and did not open within the load timeout; try again","code":"load_timeout"}}`, http.StatusServiceUnavailable)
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
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	apitest.MadeImage(t, f, events)
	if images.Load() != 2 {
		t.Fatalf("image requests: %d, want a retry after the 503", images.Load())
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"video","model":"`+radiancefake.VideoModel+`","request":{"prompt":"a gum tree"}}`, nil, 202).Body.Close()
	apitest.DoneResult(t, events)
	if videos.Load() != 2 {
		t.Fatalf("video submits: %d, want one more after the 404", videos.Load())
	}
}

// A model Radiance can't run fails the job at once with its short reason; a load Radiance says may
// pass is sent again (TestRadianceBusyAndRestartsAreRetried).
func TestUnsupportedFailsAtOnce(t *testing.T) {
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
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:unsupported"}}`, nil, 202).Body.Close()
	if failed := string(apitest.EventOf(t, events, "job.failed").Data); !strings.Contains(failed, "Not supported on this machine") || sent.Load() != 1 {
		t.Fatalf("%d requests, %s", sent.Load(), failed)
	}
}
