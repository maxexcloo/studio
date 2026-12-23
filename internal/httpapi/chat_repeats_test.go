package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// A prompt repeating an earlier one is rewritten as a new scene before it queues, unless the person
// asked for the same again.
func TestChatRewritesRepeatedPrompts(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var queued []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		var body map[string]json.RawMessage
		_ = json.Unmarshal(data, &body)
		switch r.URL.Path {
		case "/v1/chat/completions":
			var messages []map[string]string
			_ = json.Unmarshal(body["messages"], &messages)
			// The rewrite gets a new scene for the one repeating prompt.
			// A run its call left unnamed is named from the request.
			if strings.Contains(messages[0]["content"], "Name a run") {
				messages[len(messages)-1]["content"] = `fixture:reply {"title":"Harbour Bicycles","notes":"Bicycles by the sea, as asked."}`
				body["messages"], _ = json.Marshal(messages)
				data, _ = json.Marshal(body)
			}
			if strings.Contains(messages[0]["content"], "Rewrite each as a new scene") {
				messages[len(messages)-1]["content"] = `fixture:reply {"prompts":["A violinist plays on a rooftop at noon."]}`
				body["messages"], _ = json.Marshal(messages)
				data, _ = json.Marshal(body)
			}
		case "/v1/images/generations":
			var prompt string
			_ = json.Unmarshal(body["prompt"], &prompt)
			mu.Lock()
			queued = append(queued, prompt)
			mu.Unlock()
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	turn := func(repeat bool) {
		call := map[string]any{"models": []string{radiancefake.ImageModel}, "repeat": repeat,
			"prompts": []string{"A red bicycle by a lighthouse at dawn.", "A red bicycle beside a lighthouse at dawn."}}
		if !repeat {
			call["title"], call["notes"] = "Lighthouse Rides", "Trying bicycles by the sea."
		}
		args, _ := json.Marshal(call)
		body, _ := json.Marshal(map[string]any{"content": "fixture:tool generate " + string(args)})
		request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
		// The jobs can finish before the turn's last reply, so the events are counted in any order.
		idle, done := false, 0
		until(t, ev, func(e event) bool {
			switch e.kind {
			case "chat.turn":
				if !strings.Contains(string(e.data), `"status":"idle"`) {
					t.Fatalf("turn failed: %s", e.data)
				}
				idle = true
			case "job.done":
				done++
			case "job.failed":
				t.Fatalf("job failed: %s", e.data)
			}
			return idle && done == 2
		})
	}
	turn(false)
	// The run carries the title and notes Chat's call gave it.
	if sets, err := f.db.Sets(t.Context(), 1, store.GalleryFilter{}, 0, 5); err != nil || len(sets) != 1 || sets[0].Title != "Lighthouse Rides" || sets[0].Notes != "Trying bicycles by the sea." {
		t.Fatalf("the run's title and notes: %+v %v", sets, err)
	}
	// Asking for the same again in the next turn queues it again, even with the same arguments.
	turn(true)
	turn(true)
	// A call that names no run has Studio name it.
	if sets, err := f.db.Sets(t.Context(), 1, store.GalleryFilter{}, 0, 5); err != nil || len(sets) != 3 || !slices.ContainsFunc(sets, func(s store.GallerySet) bool {
		return s.Title == "Harbour Bicycles" && s.Notes == "Bicycles by the sea, as asked."
	}) {
		t.Fatalf("the unnamed run's title and notes: %+v %v", sets, err)
	}
	mu.Lock()
	defer mu.Unlock()
	slices.Sort(queued)
	want := []string{"A red bicycle beside a lighthouse at dawn.", "A red bicycle beside a lighthouse at dawn.",
		"A red bicycle by a lighthouse at dawn.", "A red bicycle by a lighthouse at dawn.", "A red bicycle by a lighthouse at dawn.",
		"A violinist plays on a rooftop at noon."}
	if !slices.Equal(queued, want) {
		t.Fatalf("queued %q, want %q", queued, want)
	}
}
