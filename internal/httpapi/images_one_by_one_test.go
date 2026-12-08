package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAJobsImagesRenderOneAfterAnother(t *testing.T) {
	fake := radiancefake.New()
	var mu sync.Mutex
	var sent []struct {
		N    int
		Seed uint64
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			body, _ := io.ReadAll(r.Body)
			var request struct {
				N    int
				Seed uint64
			}
			_ = json.Unmarshal(body, &request)
			mu.Lock()
			sent = append(sent, request)
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","n":3,"seed":7}}`, nil, 202).Body.Close()
	var done store.Job
	if json.Unmarshal(eventOf(t, events, "job.done").data, &done) != nil || len(done.ResultIDs) != 3 {
		t.Fatalf("job: %+v", done)
	}
	mu.Lock()
	defer mu.Unlock()
	// Radiance renders a request's images together, so each image is its own request.
	if len(sent) != 3 || sent[0].N != 1 || sent[0].Seed != 7 || sent[1].Seed != 8 || sent[2].Seed != 9 {
		t.Fatalf("Radiance was asked for %+v", sent)
	}
}
