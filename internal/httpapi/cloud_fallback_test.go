package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestCloudFallsBackToLocalModel(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_CLOUD", "fixture")
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/images/generations" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusTooManyRequests)
		io.WriteString(w, `{"error":"usage limit reached"}`)
	}))
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1,
			"fallback": map[string]any{"image": radiancefake.ImageModel}}},
	})
	ev := stream(t, f, "")
	body := `{"kind":"cloud.image","model":"grok-imagine-image","request":{"prompt":"A gum tree","seed":7,"aspect_ratio":"1:1"}}`
	refused := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
	if refused.Kind != "cloud.image" {
		t.Fatalf("the first job should try the cloud: %+v", refused)
	}
	var done store.Job
	if err := json.Unmarshal(eventOf(t, ev, "job.done").data, &done); err != nil || done.ID != refused.ID ||
		done.Kind != "image" || done.Model != radiancefake.ImageModel || len(done.ResultIDs) != 1 {
		t.Fatalf("refused cloud job did not rerun locally: %+v %v", done, err)
	}
	item := readJSON[store.Media](t, request(t, f, "GET", fmt.Sprint("/api/media/", done.ResultIDs[0]), "", nil, 200))
	var params struct {
		Seed         int
		AspectRatio  *string `json:"aspect_ratio"`
		FallbackFrom struct{ Model, Reason string }
	}
	if json.Unmarshal(item.Params, &params) != nil || params.FallbackFrom.Model != "grok-imagine-image" ||
		params.FallbackFrom.Reason != "quota" || params.Seed != 7 || params.AspectRatio != nil {
		t.Fatalf("fallback was not recorded: %s", item.Params)
	}
	admitted := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
	if admitted.Kind != "image" || admitted.Model != radiancefake.ImageModel {
		t.Fatalf("a job past the daily limit should queue locally: %+v", admitted)
	}
	eventOf(t, ev, "job.done")
}
