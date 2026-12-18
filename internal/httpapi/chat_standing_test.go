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

// A later turn reaches the model with the earlier asks and the rule that they hold, so a count or an
// exclusion set once isn't dropped; a turn without generation gets a plain prompt.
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
			// The chat's title is written by its own request, which may come after a turn ends.
			if !strings.HasPrefix(body.Messages[len(body.Messages)-1].Content, "User: ") {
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
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	send := func(ask string, generate bool) {
		body, _ := json.Marshal(map[string]any{"content": ask, "allowGeneration": generate})
		request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
		for !strings.Contains(string(eventOf(t, ev, "chat.turn").data), `"status":"idle"`) {
		}
	}
	send("Make 20 distinct lighthouses, no boats", true)
	send("Now at dusk", true)
	mu.Lock()
	if len(users) != 2 || !strings.Contains(users[0], "20 distinct") {
		t.Fatalf("the second turn sent %q", users)
	}
	for _, rule := range []string{"holds for every later request", "never name it", "unless a tool call in this reply did it"} {
		if !strings.Contains(system, rule) {
			t.Errorf("the system message lacks %q", rule)
		}
	}
	mu.Unlock()
	// Without generation the chat is a plain one, told its tools only read.
	send("How do lighthouses work?", false)
	mu.Lock()
	defer mu.Unlock()
	if !strings.Contains(system, "Format replies in Markdown") || !strings.Contains(system, "only look things up") || strings.Contains(system, "generation") {
		t.Errorf("a chat without generation was told %q", system)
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
			lasts = append(lasts, body.Messages[len(body.Messages)-1].Content)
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
	request(t, f, "POST", path+"/messages", `{"content":"fixture:reply Here are 20 all-new ones.","allowGeneration":true}`, nil, 202).Body.Close()
	for !strings.Contains(string(eventOf(t, ev, "chat.turn").data), `"status":"idle"`) {
	}
	mu.Lock()
	defer mu.Unlock()
	// The chat's title is written by its own request, which may come before the turn ends.
	turn := slices.DeleteFunc(slices.Clone(lasts), func(last string) bool { return strings.HasPrefix(last, "User: ") })
	if len(turn) != 2 || !strings.Contains(turn[1], "no tool ran") {
		t.Fatalf("the model was sent %q", lasts)
	}
}
