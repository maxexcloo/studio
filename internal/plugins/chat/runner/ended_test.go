package runner_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/plugins/chat/origin"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	"github.com/maxexcloo/studio/internal/plugins/chat/turn"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A turn that ends between a reply and its call, as when the account is disabled there, ends the
// batch the reply had started.
func TestChatEndsAStreamedBatchWithItsTurn(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		arguments, _ := json.Marshal(`{"total":2,"prompts":["A heron at dawn.","A ferry in fog."]}`)
		fmt.Fprintf(w, `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"one","type":"function","function":{"name":"generate","arguments":%s}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n", arguments)
	}))
	defer upstream.Close()
	gateway := radiance.NewGateway(upstream.URL, "")
	turns := make(chan plugin.ChatTurn, 8)
	var s *assistant.Service
	var a accounts.Account
	var calling *runner.Service
	var worked <-chan struct{}
	s, a = chattest.New(t, func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
		reply, err := asking.Ask(ctx, gateway, model, messages, tools, delta)
		worked, _ = calling.UnderWay("c")
		if err == nil {
			err = s.Store.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "UPDATE accounts SET disabled=1 WHERE id=?", a.ID)
				return err
			})
		}
		return reply, err
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Tools = map[string]plugin.Tool{"generate": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object","properties":{"prompts":{"type":"array"}}}`),
		Call: func(context.Context, accounts.Account, json.RawMessage) (any, error) { return map[string]any{}, nil }}}

	f := files.New(s)
	c := conversations.New(s, f)
	k, w := calls.New(s, c), writer.New(s, c)
	calling = runner.New(s, c, k, w)
	service := turn.New(s, turn.Parts{Files: f, Conversations: c, Calls: k, Origin: origin.New(s, c, f), Writer: w, Briefing: briefing.New(s),
		Answering: answering.New(s, c), Runner: calling})
	stopping, stop := context.WithCancel(t.Context())
	stop()
	t.Cleanup(func() { service.Shutdown(stopping) })

	chattest.Exec(t, s.Store)("INSERT INTO chat_messages(id,conversation_id,turn,role,content,value) VALUES (1,'c','t','user','Two pictures of the harbour','{}')")
	chattest.Exec(t, s.Store)("UPDATE chat_conversations SET head=1 WHERE id='c'")
	if _, err := service.Regenerate(t.Context(), a, wire.RegenerateRequest{ID: "c"}); err != nil {
		t.Fatal(err)
	}
	select {
	case ended := <-turns:
		if ended.Status != "failed" {
			t.Errorf("the turn ended %s", ended.Status)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the turn did not finish")
	}
	if worked == nil {
		t.Fatal("the reply started no batch")
	}
	select {
	case <-worked:
	case <-time.After(5 * time.Second):
		t.Error("the batch still waits for prompts")
	}
	if _, ok := calling.UnderWay("c"); ok {
		t.Error("the batch is still the chat's")
	}
}
