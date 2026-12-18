package chat

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A reply reaches the thread as its model streams it: the first words are published while the
// model is still writing the rest.
func TestTurnPublishesDeltasAsTheyArrive(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	migrations, _ := fs.Sub(embedded, "migrations")
	if err := db.MigratePlugin(ctx, "chat", migrations); err != nil {
		t.Fatal(err)
	}
	a := store.Account{Access: store.Access{Features: map[string]bool{"cloudModels": true}}}
	err = db.Write(ctx, func(tx *sql.Tx) error {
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
	turns := make(chan map[string]string, 4)
	s := &service{Services: plugin.Services{Store: db, Context: ctx, Enabled: func(string) bool { return false },
		Publish: func(_ int64, kind string, value any) error {
			switch kind {
			case "delta":
				published <- value.(map[string]string)["text"]
			case "turn":
				turns <- value.(map[string]string)
			}
			return nil
		},
		Cloud: &plugin.Cloud{
			Models: func(context.Context) ([]radiance.Model, error) { return listed, nil },
			Converse: func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
				return gateway.Chat(ctx, model, messages, tools, delta)
			}}},
		running: map[string]context.CancelCauseFunc{}, drafts: map[string]*draft{}, waiting: map[string]string{}}
	t.Cleanup(s.wg.Wait)

	ask := func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
		return nil, []Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Why is the sky blue?"}}}, nil
	}
	if _, err := s.begin(ctx, a, "c", "cloud/talker", generation{}, nil, ask); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case turn := <-turns:
			if turn["status"] != "running" {
				m, err := s.records(ctx, a.ID, "c", 0, true)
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
