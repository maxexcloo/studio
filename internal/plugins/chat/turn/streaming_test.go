package turn

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A reply reaches the thread as its model streams it: the first words are published while the
// model is still writing the rest.
func TestTurnPublishesDeltasAsTheyArrive(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := chattest.NewStore(t)
	a := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true}}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
			VALUES ('c',?,'Sky','cloud/talker','idle','','t',0)`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// The stub writes its first words, then waits until they are published before finishing.
	published := make(chan string, 16)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(text, finish string) {
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q},\"finish_reason\":%q}]}\n\n", text, finish)
			w.(http.Flusher).Flush()
		}
		chunk("The sky ", "")
		select {
		case <-published:
		case <-time.After(10 * time.Second):
			t.Error("the first words were not published while the reply was still streaming")
		}
		chunk("is blue.", "stop")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(server.Close)
	gateway := radiance.New(server.URL, "")
	listed := []radiance.Model{{ID: "cloud/talker"}}
	listed[0].Capabilities.Chat = true
	turns := make(chan plugin.ChatTurn, 4)
	s := newService(assistant.New(plugin.Services{Store: db, Context: ctx, Enabled: func(string) bool { return false }, Assistant: chattest.Assistant(),
		Publish: func(_ int64, kind string, value any) error {
			switch kind {
			case "chat.delta":
				published <- value.(wire.StreamedText).Text
			case "chat.turn":
				turns <- value.(plugin.ChatTurn)
			}
			return nil
		},
		Cloud: &plugin.Cloud{
			Models: func(context.Context) ([]radiance.Model, error) { return listed, nil },
			Converse: func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
				return asking.Ask(ctx, gateway, model, messages, tools, delta)
			}}}))
	t.Cleanup(s.wait)

	ask := func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Why is the sky blue?"}}}, nil
	}
	if _, err := s.begin(ctx, a, "c", "cloud/talker", nil, ask); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case turn := <-turns:
			if turn.Status != "running" {
				m, err := s.conversations.Records(ctx, a.ID, "c", 0, true)
				if err != nil || len(m) == 0 || m[len(m)-1].Content != "The sky is blue." {
					t.Fatalf("the turn ended %v without the whole reply: %v", turn, err)
				}
				return
			}
		case <-time.After(20 * time.Second):
			t.Fatal("the turn did not finish")
		}
	}
}
