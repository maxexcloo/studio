package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestImageWorkflowAndDelete(t *testing.T) {
	t.Parallel()
	firstPreviewFetched := make(chan struct{})
	secondPreviewFetched := make(chan struct{})
	var imageRequests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-key" {
			http.Error(w, "bad fixture key", 401)
			return
		}
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"object":"list","data":[{"id":"fixture"}]}`)
			return
		}
		var request map[string]any
		if r.URL.Path != "/v1/images/generations" || json.NewDecoder(r.Body).Decode(&request) != nil ||
			request["stream"] != true || request["partial_images"] != float64(3) || request["model"] != "fixture" {
			http.Error(w, "unexpected image request", 400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "event: image_generation.partial_image\ndata: {\"type\":\"image_generation.partial_image\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\",\"partial_image_index\":1}\n\n", apitest.PNG)
		w.(http.Flusher).Flush()
		if imageRequests.Add(1) == 1 {
			select {
			case <-firstPreviewFetched:
			case <-r.Context().Done():
				return
			}
			fmt.Fprintf(w, "event: image_generation.partial_image\ndata: {\"type\":\"image_generation.partial_image\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\",\"partial_image_index\":2}\n\n", apitest.PNG)
			w.(http.Flusher).Flush()
			select {
			case <-secondPreviewFetched:
			case <-r.Context().Done():
				return
			}
		}
		fmt.Fprintf(w, "event: image_generation.completed\ndata: {\"type\":\"image_generation.completed\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\",\"seed\":18446744073709551615}\n\n", apitest.PNG)
	}))
	defer upstream.Close()

	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	models := apitest.ReadJSON[struct{ Data []struct{ ID string } }](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
	if len(models.Data) != 1 || models.Data[0].ID != "fixture" {
		t.Fatalf("unexpected models: %+v", models)
	}
	events := apitest.Stream(t, f, "")
	job := apitest.Submit(t, f, "image")
	queued := apitest.EventOf(t, events, "job.queued")
	previewPath := fmt.Sprintf("/api/jobs/%d/previews/0", job.ID)
	checkPreview := func(ev apitest.Event, step int) {
		t.Helper()
		want := fmt.Sprintf(`{"index":0,"step":%d,"url":%q}`, step, previewPath)
		if string(ev.Data) != want {
			t.Fatalf("unexpected preview event: %s", ev.Data)
		}
		response := apitest.Request(t, f, "GET", previewPath, "", nil, 200)
		defer response.Body.Close()
		preview, err := io.ReadAll(response.Body)
		raw, _ := base64.StdEncoding.DecodeString(apitest.PNG)
		if err != nil || string(preview) != string(raw) || response.Header.Get("Cache-Control") != "no-store" ||
			response.Header.Get("Content-Type") != "image/png" {
			t.Fatal("preview response did not match the Radiance fixture")
		}
	}
	checkPreview(apitest.EventOf(t, events, "job.partial"), 1)
	if _, ok := f.Queue.Preview(2, job.ID, 0); ok {
		t.Fatal("another account was given a job's preview")
	}
	close(firstPreviewFetched)
	apitest.Progress(t, events, "25")
	// The second preview follows within stepEvery, so it updates the URL without an event.
	close(secondPreviewFetched)
	apitest.EventOf(t, events, "media.created")
	done := apitest.EventOf(t, events, "job.done")
	apitest.Request(t, f, "GET", previewPath, "", nil, 404).Body.Close()
	var complete jobs.Job
	if err := json.Unmarshal(done.Data, &complete); err != nil || complete.ID != job.ID || len(complete.Results) != 1 {
		t.Fatalf("unexpected result: %s", done.Data)
	}
	// A resumed stream replays what was saved after the queued event, not passing previews.
	tracker := apitest.Stream(t, f, queued.ID)
	if ev := apitest.Until(t, tracker, func(ev apitest.Event) bool { return ev.Kind == "job.partial" || ev.Kind == "media.created" }); ev.Kind != "media.created" {
		t.Fatalf("a preview was replayed: %s", ev.Data)
	}

	second := apitest.Submit(t, f, "image")
	apitest.EventOf(t, tracker, "job.done") // Replays the first completion.
	secondDone := apitest.EventOf(t, tracker, "job.done")
	if err := json.Unmarshal(secondDone.Data, &complete); err != nil || complete.ID != second.ID {
		t.Fatalf("unexpected second result: %s", secondDone.Data)
	}
	latest := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?limit=1", "", nil, 200))
	if len(latest.Items) != 1 || latest.NextCursor == "" || latest.Items[0].ID != complete.Results[0].ID {
		t.Fatalf("unexpected first page: %+v", latest)
	}
	earlier := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?limit=1&cursor="+latest.NextCursor, "", nil, 200))
	if len(earlier.Items) != 1 || earlier.NextCursor != "" {
		t.Fatalf("unexpected final page: %+v", earlier)
	}
	item := earlier.Items[0]
	if item.Width != 1 || item.Height != 1 || item.MIME != "image/png" || item.Prompt != "a gum tree" ||
		item.Settings.Seed == nil || *item.Settings.Seed != 18446744073709551615 {
		t.Fatalf("unexpected media metadata: %+v", item)
	}
	path := fmt.Sprintf("/api/media/%d", item.ID)
	want, _ := base64.StdEncoding.DecodeString(apitest.PNG)
	// The file is Radiance's picture with its prompt and settings written in, so it is larger.
	if described := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", path, "", nil, 200)); described.FileName != fmt.Sprintf("studio-%d.png", item.ID) || described.FileSize <= int64(len(want)) {
		t.Fatalf("generated file described as %q, %d bytes", described.FileName, described.FileSize)
	}
	clean := apitest.Request(t, f, "GET", path+"/file?size=clean", "", nil, 200)
	data, _ := io.ReadAll(clean.Body)
	clean.Body.Close()
	if string(data) != string(want) {
		t.Fatalf("the clean file is not the picture Radiance made: %q", data)
	}
	file := apitest.Request(t, f, "GET", path+"/file", "", map[string]string{"Range": "bytes=0-7"}, 206)
	data, _ = io.ReadAll(file.Body)
	file.Body.Close()
	if string(data) != string(want[:8]) || !strings.Contains(file.Header.Get("Cache-Control"), "immutable") || file.Header.Get("Vary") != "Cookie" {
		t.Fatalf("unexpected ranged response: %x %v", data, file.Header)
	}
	for _, rendition := range []string{"/thumb", "/file?size=display"} {
		response := apitest.Request(t, f, "GET", path+rendition, "", nil, 200)
		response.Body.Close()
		if response.Header.Get("Content-Type") != "image/webp" {
			t.Fatal(rendition, response.Header)
		}
	}
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	apitest.EventOf(t, tracker, "media.deleted")
	apitest.Request(t, f, "GET", path+"/file", "", nil, 404).Body.Close()
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", latest.Items[0].ID), "", nil, 200).Body.Close()
}

func TestVideoResumesAfterRestart(t *testing.T) {
	t.Parallel()
	var starts atomic.Int32
	var finished atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/videos":
			starts.Add(1)
			io.WriteString(w, `{"id":"fixture-video","status":"queued"}`)
		case "GET /v1/videos/fixture-video":
			if finished.Load() {
				io.WriteString(w, `{"id":"fixture-video","status":"completed","progress":100,"size":"1280x720","seconds":"2.50"}`)
			} else {
				io.WriteString(w, `{"id":"fixture-video","status":"in_progress","progress":42}`)
			}
		case "GET /v1/videos/fixture-video/content":
			io.WriteString(w, "fixture MP4")
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	dir := t.TempDir()
	first := apitest.Studio(t, dir, upstream.URL)
	before := apitest.Stream(t, first, "")
	job := apitest.Submit(t, first, "video")
	apitest.Progress(t, before, "42")
	first.Stop()
	resumed := apitest.Studio(t, dir, upstream.URL)
	after := apitest.Stream(t, resumed, "")
	finished.Store(true)
	done := apitest.EventOf(t, after, "job.done")
	var result jobs.Job
	if err := json.Unmarshal(done.Data, &result); err != nil || result.ID != job.ID || starts.Load() != 1 || len(result.Results) != 1 {
		t.Fatalf("did not resume existing Radiance job: %s, starts=%d", done.Data, starts.Load())
	}
	m := apitest.ReadJSON[items.Media](t, apitest.Request(t, resumed, "GET", fmt.Sprintf("/api/media/%d", result.Results[0].ID), "", nil, 200))
	if m.Duration != 2.5 || m.Width != 1280 || m.Height != 720 || m.Kind != "video" {
		t.Fatalf("unexpected video: %+v", m)
	}
}

func TestCancelVideoWhileSubmitting(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name               string
		response, attempts int
		status             string
	}{
		{"accepted", http.StatusNoContent, 1, "cancelled"},
		{"already gone", http.StatusNotFound, 1, "cancelled"},
		{"already finished", http.StatusConflict, 1, "cancelled"},
		{"upstream unavailable", http.StatusServiceUnavailable, 3, "failed"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			checkVideoCancellation(t, test.response, test.attempts, test.status)
		})
	}
}

func checkVideoCancellation(t *testing.T, response, attempts int, status string) {
	t.Helper()
	started := make(chan struct{})
	release := make(chan struct{})
	var deleted atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/videos":
			close(started)
			select {
			case <-release:
				io.WriteString(w, `{"id":"fixture-video","status":"queued"}`)
			case <-r.Context().Done():
			}
		case "DELETE /v1/videos/fixture-video":
			deleted.Add(1)
			w.WriteHeader(response)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	events := apitest.Stream(t, f, "")
	job := apitest.Submit(t, f, "video")
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("Radiance did not receive job")
	}
	path := fmt.Sprintf("/api/jobs/%d", job.ID)
	apitest.Request(t, f, "DELETE", path, "", nil, 202).Body.Close()
	close(release)
	apitest.EventOf(t, events, "job."+status)
	if got := int(deleted.Load()); got != attempts {
		t.Fatalf("got %d upstream cancellation attempts, want %d", got, attempts)
	}
	result := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if result.Status != status || len(result.Results) != 0 {
		t.Fatalf("unexpected cancellation result: %+v", result)
	}
	if status == "failed" && result.Error != "Studio could not stop this run" {
		t.Fatalf("unclear cancel failure: %q", result.Error)
	}
}
