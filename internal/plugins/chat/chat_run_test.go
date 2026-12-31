package chat_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A person runs a generation call again from its card with a changed prompt: the call goes through
// the tool as the model's would, joins the thread with its result, and the model hears what changed.
// Lookups and unknown calls don't run again.
func TestRunCallAgain(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 8)
	shared, a := chattest.New(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if messages[len(messages)-1].Role == "user" {
			generate := radiance.ChatCall{ID: "call", Type: "function"}
			generate.Function.Name, generate.Function.Arguments = "generate", `{"prompts":["A heron at dawn"]}`
			lookup := radiance.ChatCall{ID: "look", Type: "function"}
			lookup.Function.Name, lookup.Function.Arguments = "models", `{}`
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{generate, lookup}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "I queued one picture of a heron."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	calls := make(chan string, 4)
	shared.Tools = map[string]plugin.Tool{
		"generate": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(_ context.Context, _ accounts.Account, raw json.RawMessage) (any, error) {
			calls <- string(raw)
			if strings.Contains(string(raw), "unknown") {
				return nil, plugin.ToolError{Message: "Choose a model from models"}
			}
			return map[string]any{"jobs": []map[string]any{{"id": 1, "status": "queued"}}}, nil
		}},
		"models": {InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(context.Context, accounts.Account, json.RawMessage) (any, error) {
			return []string{}, nil
		}},
	}
	parts, err := chat.Plugin{}.Configure(shared.Services, nil)
	if err != nil {
		t.Fatal(err)
	}
	stopping, stop := context.WithCancel(t.Context())
	stop()
	t.Cleanup(func() { parts.Tasks[0](stopping) })
	post := func(path, call, body string) int {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.SetPathValue("id", "c")
		r.SetPathValue("callId", call)
		w := httptest.NewRecorder()
		at := slices.IndexFunc(parts.Routes, func(r plugin.Route) bool { return r.Method == http.MethodPost && r.Path == path })
		parts.Routes[at].Handler.Serve(w, r, a)
		if w.Code == http.StatusAccepted {
			for turn := range turns {
				if turn.Status != "running" {
					break
				}
			}
		}
		return w.Code
	}
	if code := post("/conversations/{id}/messages", "", `{"content":"Make a picture of a heron"}`); code != http.StatusAccepted {
		t.Fatalf("the message was not taken: %d", code)
	}
	<-calls

	run := func(call, body string) int { return post("/conversations/{id}/calls/{callId}/run", call, body) }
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

	records, err := conversations.New(shared).Records(t.Context(), a.ID, "c", 0, true)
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

// A call from when Studio wrote scenes for Chat runs again with the prompts written then, which its result
// has, and with the person's own prompt where they changed it.
func TestAnOldCallForScenesRunsItsPromptsAgain(t *testing.T) {
	t.Parallel()
	const old = `{"prompt":"People at work","scenes":2,"count":1}`
	for name, test := range map[string]struct {
		body string
		want []string
	}{
		"as it was":        {`{}`, pictures[:2]},
		"another setting":  {`{"arguments":{"prompt":"People at work","scenes":2,"count":1,"size":"1024x1024"}}`, pictures[:2]},
		"their own prompt": {`{"arguments":{"prompt":"` + pictures[4] + `","scenes":2,"count":1}}`, pictures[4:5]},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{reply: func(_ int, _ []said, st *stream) { st.text("Done.") }}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			base := "/api/plugins/chat/conversations"
			id := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
			path := base + "/" + id
			call, _ := json.Marshal(map[string]any{"tool_calls": []radiance.ChatCall{{ID: "old", Type: "function", Function: radiance.ChatFunction{Name: "generate", Arguments: old}}}})
			result, _ := json.Marshal(map[string]any{"jobs": []map[string]any{{"id": 1, "prompt": pictures[0]}, {"id": 2, "prompt": pictures[1]}}})
			apitest.Exec(t, f, `INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,parent) VALUES
				(1,?1,'t','user','People at work','{}',0),(2,?1,'t','assistant','',?2,1),(3,?1,'t','tool',?3,'{"tool_call_id":"old"}',2)`, id, string(call), string(result))
			apitest.Exec(t, f, `UPDATE chat_conversations SET head=3 WHERE id=?`, id)
			apitest.Request(t, f, "POST", path+"/calls/old/run", test.body, nil, 202).Body.Close()
			settled(t, f, path)
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, test.want) {
				t.Errorf("queued %q, want %q", got, test.want)
			}
		})
	}
}
