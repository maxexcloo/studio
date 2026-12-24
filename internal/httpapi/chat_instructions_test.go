package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A chat starts with the account's Chat Instructions, keeps its own when renamed, passes them to
// a fork and sends them before Studio's prompt.
func TestChatSendsItsOwnInstructionsFirst(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var system string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/v1/chat/completions" {
			var body struct {
				Messages []struct{ Role, Content string }
			}
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			if !written(body.Messages) && body.Messages[0].Role == "system" {
				system = body.Messages[0].Content
			}
			mu.Unlock()
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatInstructions":"Answer like a ship's captain."}`, nil, 200).Body.Close()
	base := "/api/plugins/chat/conversations"
	type conversation struct{ ID, Instructions string }
	c := apitest.ReadJSON[conversation](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201))
	if c.Instructions != "Answer like a ship's captain." {
		t.Fatalf("a new chat started with %q", c.Instructions)
	}
	path := base + "/" + c.ID
	if c = apitest.ReadJSON[conversation](t, apitest.Request(t, f, "PUT", path, `{"title":"Sea","model":"fixture-chat"}`, nil, 200)); c.Instructions != "Answer like a ship's captain." {
		t.Fatalf("renaming changed the instructions to %q", c.Instructions)
	}
	c = apitest.ReadJSON[conversation](t, apitest.Request(t, f, "PUT", path, `{"title":"Sea","model":"fixture-chat","instructions":"Answer in rhyme."}`, nil, 200))
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Hello"}`, nil, 202).Body.Close()
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	mu.Lock()
	if !strings.HasPrefix(system, "The person's standing instructions for this chat, which hold for every request until they change them:\nAnswer in rhyme.\n\nYou are ") {
		t.Errorf("the model was told %q", system)
	}
	mu.Unlock()
	thread := apitest.ReadJSON[struct{ Messages []struct{ ID int64 } }](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	body, _ := json.Marshal(map[string]int64{"messageId": thread.Messages[0].ID})
	if fork := apitest.ReadJSON[conversation](t, apitest.Request(t, f, "POST", path+"/fork", string(body), nil, 201)); fork.Instructions != "Answer in rhyme." {
		t.Errorf("the fork has %q", fork.Instructions)
	}
	if c = apitest.ReadJSON[conversation](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat","instructions":""}`, nil, 201)); c.Instructions != "" {
		t.Errorf("a chat started without instructions has %q", c.Instructions)
	}
}
