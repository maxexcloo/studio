package chat

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A person runs a generation call again from its card with a changed prompt: the call goes through
// the tool as the model's would, joins the thread with its result, and the model hears what changed.
// Lookups and unknown calls don't run again.
func TestRunCallAgain(t *testing.T) {
	turns := make(chan map[string]string, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if messages[len(messages)-1].Role == "user" {
			generate := radiance.ChatCall{ID: "call", Type: "function"}
			generate.Function.Name, generate.Function.Arguments = "generate", `{"prompts":["A heron at dawn"]}`
			lookup := radiance.ChatCall{ID: "look", Type: "function"}
			lookup.Function.Name, lookup.Function.Arguments = "models", `{}`
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{generate, lookup}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "I queued one picture of a heron."}, nil
	}, func(kind string, value any) {
		if kind == "turn" {
			turns <- value.(map[string]string)
		}
	})
	calls := make(chan string, 4)
	s.Tools = map[string]plugin.Tool{
		"generate": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(ctx context.Context, _ store.Account, raw json.RawMessage) (any, error) {
			if asked := queue.Asked(ctx); len(asked) != 1 || asked[0] != "Make a picture of a heron" {
				t.Errorf("the call wasn't given what was asked: %q", asked)
			}
			calls <- string(raw)
			if strings.Contains(string(raw), "unknown") {
				return nil, plugin.ToolError{Message: "Choose a model from models"}
			}
			return map[string]any{"jobs": []map[string]any{{"id": 1, "status": "queued"}}}, nil
		}},
		"models": {InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
			return []string{}, nil
		}},
	}
	say(t, s, a, turns, "Make a picture of a heron")
	<-calls

	run := func(call, body string) int {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.SetPathValue("id", "c")
		r.SetPathValue("callId", call)
		w := httptest.NewRecorder()
		s.runCall(w, r, a)
		if w.Code == http.StatusAccepted {
			for turn := range turns {
				if turn["status"] != "running" {
					break
				}
			}
		}
		return w.Code
	}
	if code := run("look", `{}`); code != http.StatusBadRequest {
		t.Fatalf("a lookup ran again: %d", code)
	}
	if code := run("gone", `{}`); code != http.StatusBadRequest {
		t.Fatalf("an unknown call ran: %d", code)
	}
	if code := run("call", `{"arguments":{"prompts":["A heron at dusk"]}}`); code != http.StatusAccepted {
		t.Fatalf("the call did not run again: %d", code)
	}
	select {
	case args := <-calls:
		if args != `{"count":1,"prompts":["A heron at dusk"]}` {
			t.Fatalf("the tool ran with %s", args)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the tool did not run")
	}
	if code := run("call", `{"arguments":{"prompts":["A heron"],"models":["unknown"]}}`); code != http.StatusAccepted {
		t.Fatalf("the refused call did not run: %d", code)
	}
	<-calls

	records, err := s.records(t.Context(), a.ID, "c", 0, true)
	if err != nil {
		t.Fatal(err)
	}
	tail := records[len(records)-4:]
	if len(tail[0].Calls) != 1 || tail[0].Calls[0].Function.Arguments != `{"prompts":["A heron at dusk"]}` ||
		tail[1].ToolCallID != tail[0].Calls[0].ID || !strings.Contains(tail[1].Content, `"jobs"`) ||
		!strings.Contains(tail[1].Content, "changing prompts") {
		t.Fatalf("the rerun was not recorded in the thread: %+v", tail[:2])
	}
	if !strings.Contains(tail[3].Content, "Choose a model from models") || !strings.Contains(tail[3].Content, "changing models, prompts") {
		t.Fatalf("the refused rerun was not recorded with its reason: %+v", tail[3])
	}
}
