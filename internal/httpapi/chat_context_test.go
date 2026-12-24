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

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A long chat sends its model only the newest turns that fit the model's context, and the
// conversation says where the messages it sent begin.
func TestChatFitsLongConversationsToTheModelsContext(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var sent []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/v1/chat/completions" {
			var body struct {
				Messages []struct{ Role, Content string }
			}
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			if !written(body.Messages) {
				sent = sent[:0]
				for _, m := range body.Messages {
					if m.Role == "user" {
						sent = append(sent, m.Content[:6])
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
	type history struct {
		Conversation struct{ ContextFrom int64 }
		Messages     []struct {
			ID   int64
			Role string
		}
	}
	// A short chat sends every turn, however many there are.
	for i := range 14 {
		apitest.Request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":"short %02d"}`, i), nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
	}
	mu.Lock()
	if len(sent) != 14 || sent[0] != "short " {
		t.Fatalf("a 14-turn chat sent %v", sent)
	}
	mu.Unlock()
	path = base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	// Each message is about 3,750 tokens by the fake's count, so its 32,768-token context holds only
	// a few once the tools and the reply's room are taken.
	for i := range 6 {
		body, _ := json.Marshal(map[string]string{"content": fmt.Sprintf("turn %d ", i) + strings.Repeat("words ", 2500)})
		apitest.Request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
	}
	h := apitest.ReadJSON[history](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	mu.Lock()
	defer mu.Unlock()
	if len(sent) == 0 || len(sent) == 6 || sent[len(sent)-1] != "turn 5" {
		t.Fatalf("the last turn sent %v", sent)
	}
	first := h.Messages[2*(6-len(sent))]
	if first.Role != "user" || h.Conversation.ContextFrom != first.ID {
		t.Fatalf("context from %d, want message %+v of %+v", h.Conversation.ContextFrom, first, h.Messages)
	}
}
