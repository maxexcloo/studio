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

	"github.com/maxexcloo/studio/internal/store"
)

func TestImageWorkflowAndTrash(t *testing.T) {
	fakeFFmpeg(t)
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
		fmt.Fprintf(w, "event: image_generation.partial_image\ndata: {\"type\":\"image_generation.partial_image\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\",\"partial_image_index\":1}\n\n", png)
		w.(http.Flusher).Flush()
		if imageRequests.Add(1) == 1 {
			select {
			case <-firstPreviewFetched:
			case <-r.Context().Done():
				return
			}
			fmt.Fprintf(w, "event: image_generation.partial_image\ndata: {\"type\":\"image_generation.partial_image\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\",\"partial_image_index\":2}\n\n", png)
			w.(http.Flusher).Flush()
			select {
			case <-secondPreviewFetched:
			case <-r.Context().Done():
				return
			}
		}
		fmt.Fprintf(w, "event: image_generation.completed\ndata: {\"type\":\"image_generation.completed\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\",\"seed\":18446744073709551615}\n\n", png)
	}))
	defer upstream.Close()

	f := studio(t, t.TempDir(), upstream.URL)
	defer f.stop()
	models := readJSON[struct{ Data []struct{ ID string } }](t, request(t, f, "GET", "/api/models", "", nil, 200))
	if len(models.Data) != 1 || models.Data[0].ID != "fixture" {
		t.Fatalf("unexpected models: %+v", models)
	}
	events := stream(t, f, "")
	job := submit(t, f, "image")
	queued := eventOf(t, events, "job.queued")
	previewPath := fmt.Sprintf("/api/jobs/%d/previews/0", job.ID)
	checkPreview := func(ev event, step int) {
		t.Helper()
		want := fmt.Sprintf(`{"index":0,"step":%d,"url":%q}`, step, previewPath)
		if string(ev.data) != want {
			t.Fatalf("unexpected preview event: %s", ev.data)
		}
		response := request(t, f, "GET", previewPath, "", nil, 200)
		defer response.Body.Close()
		preview, err := io.ReadAll(response.Body)
		raw, _ := base64.StdEncoding.DecodeString(png)
		if err != nil || string(preview) != string(raw) || response.Header.Get("Cache-Control") != "no-store" ||
			response.Header.Get("Content-Type") != "image/png" {
			t.Fatal("preview response did not match the Radiance fixture")
		}
	}
	checkPreview(eventOf(t, events, "job.partial"), 1)
	close(firstPreviewFetched)
	progress(t, events, "25")
	checkPreview(eventOf(t, events, "job.partial"), 2)
	close(secondPreviewFetched)
	eventOf(t, events, "media.created")
	done := eventOf(t, events, "job.done")
	request(t, f, "GET", previewPath, "", nil, 404).Body.Close()
	var complete store.Job
	if err := json.Unmarshal(done.data, &complete); err != nil || complete.ID != job.ID || len(complete.ResultIDs) != 1 {
		t.Fatalf("unexpected result: %s", done.data)
	}
	tracker := stream(t, f, queued.id)
	eventOf(t, tracker, "job.partial")

	second := submit(t, f, "image")
	eventOf(t, tracker, "job.done") // Replays the first completion.
	secondDone := eventOf(t, tracker, "job.done")
	if err := json.Unmarshal(secondDone.data, &complete); err != nil || complete.ID != second.ID {
		t.Fatalf("unexpected second result: %s", secondDone.data)
	}
	latest := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?limit=1", "", nil, 200))
	if len(latest.Items) != 1 || latest.NextCursor == "" || latest.Items[0].ID != complete.ResultIDs[0] {
		t.Fatalf("unexpected first page: %+v", latest)
	}
	earlier := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?limit=1&cursor="+latest.NextCursor, "", nil, 200))
	if len(earlier.Items) != 1 || earlier.NextCursor != "" {
		t.Fatalf("unexpected final page: %+v", earlier)
	}
	item := earlier.Items[0]
	if item.Width != 1 || item.Height != 1 || item.MIME != "image/png" || item.Prompt != "a gum tree" ||
		!strings.Contains(string(item.Params), `"seed":18446744073709551615`) {
		t.Fatalf("unexpected media metadata: %+v", item)
	}
	path := fmt.Sprintf("/api/media/%d", item.ID)
	want, _ := base64.StdEncoding.DecodeString(png)
	if described := readJSON[store.Media](t, request(t, f, "GET", path, "", nil, 200)); described.FileName != fmt.Sprintf("studio-%d.png", item.ID) || described.FileSize != int64(len(want)) {
		t.Fatalf("generated file described as %q, %d bytes", described.FileName, described.FileSize)
	}
	file := request(t, f, "GET", path+"/file", "", map[string]string{"Range": "bytes=0-7"}, 206)
	data, _ := io.ReadAll(file.Body)
	file.Body.Close()
	if string(data) != string(want[:8]) || !strings.Contains(file.Header.Get("Cache-Control"), "immutable") || file.Header.Get("Vary") != "Cookie" {
		t.Fatalf("unexpected ranged response: %x %v", data, file.Header)
	}
	for _, rendition := range []string{"/thumb", "/file?size=display"} {
		response := request(t, f, "GET", path+rendition, "", nil, 200)
		response.Body.Close()
		if response.Header.Get("Content-Type") != "image/webp" {
			t.Fatal(rendition, response.Header)
		}
	}
	request(t, f, "DELETE", path+"/purge", "", nil, 404).Body.Close()
	request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	eventOf(t, tracker, "media.deleted")
	trash := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?trash=true", "", nil, 200))
	if len(trash.Items) != 1 || trash.Items[0].DeletedAt == nil {
		t.Fatalf("unexpected Trash: %+v", trash)
	}
	request(t, f, "POST", path+"/restore", "", nil, 200).Body.Close()
	eventOf(t, tracker, "media.restored")
	request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	request(t, f, "DELETE", path+"/purge", "", nil, 204).Body.Close()
	eventOf(t, tracker, "media.purged")
	request(t, f, "GET", path+"/file", "", nil, 404).Body.Close()
	request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", latest.Items[0].ID), "", nil, 200).Body.Close()
}

func TestVideoResumesAfterRestart(t *testing.T) {
	fakeFFmpeg(t)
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
	first := studio(t, dir, upstream.URL)
	before := stream(t, first, "")
	job := submit(t, first, "video")
	progress(t, before, "42")
	first.stop()
	resumed := studio(t, dir, upstream.URL)
	after := stream(t, resumed, "")
	finished.Store(true)
	done := eventOf(t, after, "job.done")
	var result store.Job
	if err := json.Unmarshal(done.data, &result); err != nil || result.ID != job.ID || starts.Load() != 1 || len(result.ResultIDs) != 1 {
		t.Fatalf("did not resume existing Radiance job: %s, starts=%d", done.data, starts.Load())
	}
	m := readJSON[store.Media](t, request(t, resumed, "GET", fmt.Sprintf("/api/media/%d", result.ResultIDs[0]), "", nil, 200))
	if m.Duration != 2.5 || m.Width != 1280 || m.Height != 720 || m.Kind != "video" {
		t.Fatalf("unexpected video: %+v", m)
	}
}

func TestCancelVideoWhileSubmitting(t *testing.T) {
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
	f := studio(t, t.TempDir(), upstream.URL)
	defer f.stop()
	events := stream(t, f, "")
	job := submit(t, f, "video")
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("Radiance did not receive job")
	}
	path := fmt.Sprintf("/api/jobs/%d", job.ID)
	request(t, f, "DELETE", path, "", nil, 202).Body.Close()
	close(release)
	eventOf(t, events, "job."+status)
	if got := int(deleted.Load()); got != attempts {
		t.Fatalf("got %d upstream cancellation attempts, want %d", got, attempts)
	}
	result := readJSON[store.Job](t, request(t, f, "GET", path, "", nil, 200))
	if result.Status != status || len(result.ResultIDs) != 0 {
		t.Fatalf("unexpected cancellation result: %+v", result)
	}
	if status == "failed" && !strings.Contains(result.Error, "after 3 attempts: Radiance returned HTTP 503") {
		t.Fatalf("unclear cancel failure: %q", result.Error)
	}
}

func TestInterruptedImageRetriesOnceAfterRestart(t *testing.T) {
	started := make(chan struct{}, 2)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		started <- struct{}{}
		<-r.Context().Done()
	}))
	defer upstream.Close()
	dir := t.TempDir()
	f := studio(t, dir, upstream.URL)
	defer f.stop()
	job := submit(t, f, "image")
	received := func() {
		t.Helper()
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("Radiance did not receive job")
		}
	}
	received()
	f.stop()
	f = studio(t, dir, upstream.URL)
	result := readJSON[store.Job](t, request(t, f, "GET", fmt.Sprintf("/api/jobs/%d", job.ID), "", nil, 200))
	if result.Status != "failed" || !strings.Contains(result.Error, "interrupted by a Studio restart") {
		t.Fatalf("unexpected interrupted image: %+v", result)
	}
	// Its automatic retry reaches Radiance again.
	received()
	f.stop()
}
