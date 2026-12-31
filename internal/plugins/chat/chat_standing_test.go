package chat_test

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

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A later turn reaches the model with the earlier asks and the rule that they hold, so a count or an
// exclusion set once isn't dropped.
func TestChatKeepsEarlierAsksInLaterTurns(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var system string
	var users []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/v1/chat/completions" {
			var body struct {
				Messages []struct{ Role, Content string }
			}
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			// The chat's title and next messages are written by their own requests, which may come
			// after a turn ends, and may be asked again.
			if !written(body.Messages) {
				users = users[:0]
				for _, m := range body.Messages {
					switch m.Role {
					case "system":
						system = m.Content
					case "user":
						users = append(users, m.Content)
					}
				}
			}
			mu.Unlock()
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	send := func(ask string) {
		body, _ := json.Marshal(map[string]any{"content": ask})
		apitest.Request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
	}
	send("Make 20 distinct lighthouses, no boats")
	send("Now at dusk")
	mu.Lock()
	defer mu.Unlock()
	if len(users) != 2 || !strings.Contains(users[0], "20 distinct") {
		t.Fatalf("the second turn sent %q", users)
	}
	for _, rule := range []string{"holds until they change it", "where this request names no number", prompts.Unnamed, "a tool call in this reply"} {
		if !strings.Contains(system, rule) {
			t.Errorf("the system message lacks %q", rule)
		}
	}
}

// A reply that says it made images when no tool ran is sent back once to make them, as when the
// model answered "here are 20" to "why only six?" and made nothing.
func TestChatSendsBackAReplyThatClaimsUnmadeResults(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var lasts []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/v1/chat/completions" {
			var body struct {
				Messages []struct{ Role, Content string }
			}
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			// The chat's title and next messages are written by their own requests.
			if !written(body.Messages) {
				lasts = append(lasts, body.Messages[len(body.Messages)-1].Content)
			}
			mu.Unlock()
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"fixture:reply Here are 20 all-new ones."}`, nil, 202).Body.Close()
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	mu.Lock()
	defer mu.Unlock()
	if len(lasts) != 2 || !strings.Contains(lasts[1], "no tool ran") {
		t.Fatalf("the model was sent %q", lasts)
	}
}

// written reports whether a chat request is one of Studio's own writers after a turn, such as the
// title or next messages, which quote the turn as "User: …", rather than the turn itself.
func written(messages []struct{ Role, Content string }) bool {
	return slices.ContainsFunc(messages, func(m struct{ Role, Content string }) bool { return strings.HasPrefix(m.Content, "User: ") })
}
