package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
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
	fallbacks := readJSON[struct {
		Data []struct{ Kind, Model string }
	}](t, request(t, f, "GET", "/api/plugins/cloud/fallbacks", "", nil, 200))
	if len(fallbacks.Data) != 1 || fallbacks.Data[0].Kind != "cloud.image" || fallbacks.Data[0].Model != radiancefake.ImageModel {
		t.Fatalf("fallbacks: %+v", fallbacks)
	}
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
	if timing := item.Timing; timing == nil || timing.QueuedAt != done.CreatedAt || timing.StartedAt == nil ||
		*timing.StartedAt < timing.QueuedAt || timing.FinishedAt != done.UpdatedAt || timing.FinishedAt < *timing.StartedAt {
		t.Fatalf("the result's generation timing is wrong: %+v for %+v", item.Timing, done)
	}
	var params struct {
		Seed         int
		Size         string
		AspectRatio  *string `json:"aspect_ratio"`
		FallbackFrom struct{ Model, Reason, Message string }
	}
	if json.Unmarshal(item.Params, &params) != nil || params.FallbackFrom.Model != "grok-imagine-image" ||
		params.FallbackFrom.Reason != "quota" || params.Seed != 7 || params.AspectRatio != nil || params.Size != "1024x1024" ||
		done.Fallback != "Cloud limit reached, ran locally on "+radiancefake.ImageModel || item.Fallback != done.Fallback {
		t.Fatalf("fallback was not recorded: %s %+v", item.Params, done)
	}
	usage := readJSON[struct{ Used int }](t, request(t, f, "GET", "/api/plugins/cloud/usage", "", nil, 200))
	if usage.Used != 0 {
		t.Fatalf("the refused job's credit was not refunded: %+v", usage)
	}
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE cloud_usage SET count=1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	admitted := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
	if admitted.Kind != "image" || admitted.Model != radiancefake.ImageModel || admitted.Fallback == "" {
		t.Fatalf("a job past the daily limit should queue locally: %+v", admitted)
	}
	eventOf(t, ev, "job.fallback")
	eventOf(t, ev, "job.done")
}

func TestCloudBatchFallsBackPastTheLimit(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_CLOUD", "fixture")
	gateway := httptest.NewServer(http.NotFoundHandler())
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1,
			"fallback": map[string]any{"image": radiancefake.ImageModel}}},
	})
	ids := []int64{}
	for i := range 3 {
		item, err := f.files.Ingest(t.Context(), fmt.Sprint("grok", i), media.Input{Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png",
			Model: "grok-imagine-image", Prompt: "a gum tree", Params: json.RawMessage(`{"aspect_ratio":"16:9"}`)},
			Body: io.NopCloser(strings.NewReader("fixture media"))})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item.ID)
	}
	jobs := readJSON[recreated](t, request(t, f, "POST", "/api/media/recreate", fmt.Sprintf(`{"ids":[%d,%d,%d]}`, ids[0], ids[1], ids[2]), nil, 202)).Jobs
	if len(jobs) != 3 || jobs[0].Kind != "cloud.image" || jobs[1].Kind != "image" || jobs[2].Kind != "image" ||
		!strings.Contains(string(requestBody(t, f, jobs[2].ID)), `"size":"1360x768"`) {
		t.Fatalf("a batch past the limit should run its overflow locally in landscape: %+v", jobs)
	}
}

func requestBody(t *testing.T, f fixture, id int64) json.RawMessage {
	t.Helper()
	job, err := f.db.JobRequest(t.Context(), 1, id)
	if err != nil {
		t.Fatal(err)
	}
	return job.Request
}

// Once every Grok account has used most of its week, Dream's cloud work runs on the local fallback.
func TestDreamRunsLocallyWhileGrokCreditsAreHeld(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_CLOUD", "fixture")
	t.Setenv("STUDIO_TEST_CLIPROXY_MANAGEMENT", "management")
	cliproxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v8/management/credentials":
			io.WriteString(w, `{"files":[{"provider":"xai","auth_index":"a"}]}`)
		case "/v8/management/requests/api-call":
			io.WriteString(w, `{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":92,\"currentPeriod\":{\"end\":\"2999-01-01T00:00:00Z\"}}}"}`)
		default:
			http.Error(w, "Grok should not run while held", http.StatusInternalServerError)
		}
	}))
	defer cliproxy.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": cliproxy.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 5,
			"fallback":   map[string]any{"image": radiancefake.ImageModel},
			"grok-usage": map[string]any{"url": cliproxy.URL, "management-key-env": "STUDIO_TEST_CLIPROXY_MANAGEMENT"}}},
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel},
			"cloud-image-models": []string{"grok-imagine-image"}, "image-daily-limit": 1}},
		"taste": {Enabled: true, Settings: map[string]any{"embedding-model": radiancefake.EmbedModel}},
	})
	credits := readJSON[struct {
		Providers []struct {
			Label    string
			Used     float64
			ResetsAt string
		}
	}](t, request(t, f, "GET", "/api/plugins/cloud/text-credits", "", nil, 200))
	if len(credits.Providers) != 1 || credits.Providers[0].Label != "Grok" || credits.Providers[0].Used != 92 {
		t.Fatalf("Cloud Credits should list Grok's weekly usage: %+v", credits)
	}
	events := stream(t, f, "")
	request(t, f, "PUT", "/api/admin/work", `{"dreamImageBackend":"cloud","dreamVideoBackend":"radiance"}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	cards := dreamCards(t, f)
	if len(cards) != 1 || len(cards[0].Jobs) != 1 || cards[0].Jobs[0].Model != radiancefake.ImageModel || len(cards[0].Jobs[0].MediaIDs) != 1 {
		t.Fatalf("held cloud work did not run locally: %+v", cards)
	}
	item := readJSON[store.Media](t, request(t, f, "GET", fmt.Sprint("/api/media/", cards[0].Jobs[0].MediaIDs[0]), "", nil, 200))
	if item.Fallback != "Grok's weekly credits are nearly used, ran locally on "+radiancefake.ImageModel {
		t.Fatalf("the hold was not recorded: %q", item.Fallback)
	}
	if usage := readJSON[struct{ Used int }](t, request(t, f, "GET", "/api/plugins/cloud/usage", "", nil, 200)); usage.Used != 0 {
		t.Fatalf("held work should not use the daily limit: %+v", usage)
	}
}
