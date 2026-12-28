package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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
	var s *service
	var a store.Account
	var early *batch
	s, a = testChat(t, func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
		reply, err := gateway.Chat(ctx, model, messages, tools, delta)
		s.mu.Lock()
		early = s.batches["c"]
		s.mu.Unlock()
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
		Call: func(context.Context, store.Account, json.RawMessage) (any, error) { return map[string]any{}, nil }}}

	if turn := say(t, s, a, turns, "Two pictures of the harbour"); turn.Status != "failed" {
		t.Errorf("the turn ended %s", turn.Status)
	}
	if early == nil {
		t.Fatal("the reply started no batch")
	}
	select {
	case <-early.worked:
	case <-time.After(5 * time.Second):
		t.Error("the batch still waits for prompts")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.batches) != 0 {
		t.Error("the batch is still the chat's")
	}
}
