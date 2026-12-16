package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A generate call repeating a prompt goes back to be rewritten once; sent again unchanged, it runs,
// so the person still gets their images.
func TestChatRewritesRepeatedPromptsOnce(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	args := `{"models":["` + radiancefake.ImageModel + `"],"prompts":["A red bicycle by a lighthouse at dawn.","A red bicycle beside a lighthouse at dawn."]}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/v1/chat/completions" {
			var body map[string]json.RawMessage
			_ = json.Unmarshal(data, &body)
			var messages []struct{ Role, Content string }
			_ = json.Unmarshal(body["messages"], &messages)
			// The model answers the rejection by sending the same call again.
			if last := messages[len(messages)-1]; last.Role == "tool" && strings.Contains(last.Content, "Nothing was queued") {
				body["messages"], _ = json.Marshal([]map[string]string{{"role": "user", "content": "fixture:tool generate " + args}})
				data, _ = json.Marshal(body)
			}
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	body, _ := json.Marshal(map[string]any{"content": "fixture:tool generate " + args, "allowGeneration": true})
	request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
	if turn := eventOf(t, ev, "chat.turn"); !strings.Contains(string(turn.data), `"status":"idle"`) {
		t.Fatalf("turn failed: %s", turn.data)
	}
	var results []string
	for _, m := range readJSON[struct{ Messages []radiance.ChatMessage }](t, request(t, f, "GET", path, "", nil, 200)).Messages {
		if m.Role == "tool" {
			results = append(results, m.Content)
		}
	}
	if len(results) != 2 || !strings.Contains(results[0], "prompts 2 repeat") || !strings.Contains(results[1], `"jobs":[{"id":`) {
		t.Fatalf("the repeat should go back once, then run: %q", results)
	}
}
