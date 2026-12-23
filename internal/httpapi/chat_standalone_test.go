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
)

// A prompt that leans on an earlier turn is written out in full before it queues, as the
// generation model sees each prompt alone.
func TestChatWritesOutPromptsThatReferBack(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	whole := "A woman with a red scarf sits at a bar at night."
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
			// The rewrite is given the earlier prompt it refers to.
			if system := messages[0]["content"]; strings.Contains(system, "complete on its own") && strings.Contains(system, "red scarf") {
				reply, _ := json.Marshal(map[string][]string{"prompts": {whole}})
				messages[len(messages)-1]["content"] = "fixture:reply " + string(reply)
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
	turn := func(prompt string) {
		args, _ := json.Marshal(map[string]any{"models": []string{radiancefake.ImageModel}, "prompt": prompt})
		body, _ := json.Marshal(map[string]any{"content": "fixture:tool generate " + string(args)})
		request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
		idle, done := false, false
		until(t, ev, func(e event) bool {
			switch e.kind {
			case "chat.turn":
				if !strings.Contains(string(e.data), `"status":"idle"`) {
					t.Fatalf("turn failed: %s", e.data)
				}
				idle = true
			case "job.done":
				done = true
			case "job.failed":
				t.Fatalf("job failed: %s", e.data)
			}
			return idle && done
		})
	}
	first := "A woman with a red scarf walks along a pier at dawn."
	turn(first)
	turn("The same woman at a bar at night.")
	mu.Lock()
	defer mu.Unlock()
	if !slices.Equal(queued, []string{first, whole}) {
		t.Fatalf("queued %q, want the second written out in full", queued)
	}
}
