package httpapi_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestReferenceRolesReachRadianceOrAreRefused(t *testing.T) {
	fakeFFmpeg(t)
	var mu sync.Mutex
	sent := map[string]map[string]json.RawMessage{}
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			body, _ := io.ReadAll(r.Body)
			var fields map[string]json.RawMessage
			_ = json.Unmarshal(body, &fields)
			mu.Lock()
			sent[r.URL.Path] = fields
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	face := generated(t, f, "a portrait")
	events := stream(t, f, "")
	run := func(kind, model, role string) {
		t.Helper()
		job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":%q,"model":%q,"request":{"prompt":"x","referenceIds":[{"id":%d,"role":%q}]}}`, kind, model, face.ID, role), nil, 202))
		until(t, events, func(ev event) bool {
			if ev.kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.data)
			}
			return ev.kind == "job.done" && strings.Contains(string(ev.data), fmt.Sprintf(`"id":%d,`, job.ID))
		})
		if stored := string(requestOf(t, f, job.ID)["referenceIds"]); stored != fmt.Sprintf("[%d]", face.ID) {
			t.Fatalf("the job stored its references as %s, not bare IDs", stored)
		}
	}
	picture := func(raw json.RawMessage) bool {
		var p struct {
			URL string `json:"image_url"`
		}
		return json.Unmarshal(raw, &p) == nil && strings.HasPrefix(p.URL, "data:image/png;base64,")
	}

	run("image", radiancefake.ImageModel, "reference")
	var images []json.RawMessage
	mu.Lock()
	_ = json.Unmarshal(sent["/v1/images/edits"]["images"], &images)
	mu.Unlock()
	if len(images) != 1 || !picture(images[0]) {
		t.Fatalf("an image reference did not reach Radiance's edit pictures: %s", images)
	}
	run("video", radiancefake.VideoModel, "start")
	mu.Lock()
	first := sent["/v1/videos"]["input_reference"]
	mu.Unlock()
	if !picture(first) {
		t.Fatalf("a video's start reference did not reach Radiance's input_reference: %s", first)
	}

	for _, refused := range []struct{ kind, model, reference string }{
		{"image", radiancefake.ImageModel, `{"id":%d,"role":"style"}`},
		{"image", radiancefake.ImageModel, `{"id":%d,"strength":0.8}`},
		{"image", radiancefake.ImageModel, `{"id":%d,"weight":0.8}`},
		{"video", radiancefake.VideoModel, `{"id":%d,"role":"end"}`},
	} {
		reference := fmt.Sprintf(refused.reference, face.ID)
		problem := readJSON[map[string]string](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":%q,"model":%q,"request":{"prompt":"x","referenceIds":[%s]}}`, refused.kind, refused.model, reference), nil, 400))
		if problem["field"] != "request.referenceIds" {
			t.Fatalf("%s reference %s was not refused on its field: %v", refused.kind, reference, problem)
		}
	}
}
