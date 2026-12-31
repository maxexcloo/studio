package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// newStore is a store with the Library's and the assistant's tables.
var newStore = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	if err := library.Migrate(ctx, db); err != nil {
		return err
	}
	migrations, err := fs.Sub(embedded, "migrations")
	if err != nil {
		return err
	}
	return db.MigratePlugin(ctx, "assistant", migrations)
})

// testService is a service with one account, whose cloud model "cloud/talker" converse answers.
func testService(t *testing.T, converse func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error)) (*Service, accounts.Account) {
	t.Helper()
	db := newStore(t)
	a := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true}}}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID)
	}); err != nil {
		t.Fatal(err)
	}
	listed := []radiance.Model{{ID: "cloud/talker"}}
	listed[0].Capabilities.Chat, listed[0].Capabilities.Tools = true, true
	s := New(plugin.Services{Store: db, Context: t.Context(), Enabled: func(string) bool { return false },
		Assistant: &choosing.Assistant{Model: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) { return "{}", nil }},
		Publish:   func(int64, string, any) error { return nil },
		Cloud: &plugin.Cloud{
			Models:   func(context.Context) ([]radiance.Model, error) { return listed, nil },
			Converse: converse}})
	t.Cleanup(s.wg.Wait)
	return s, a
}

// replying is a service whose writer gives each reply in turn, and the messages it was asked with.
func replying(t *testing.T, replies ...string) (*Service, accounts.Account, *[][]radiance.ChatMessage) {
	t.Helper()
	asked, written := &[][]radiance.ChatMessage{}, 0
	var mu sync.Mutex
	s, a := testService(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		mu.Lock()
		defer mu.Unlock()
		*asked = append(*asked, messages)
		if reply, ok := ideastest.Reply(messages[0].Content); ok {
			return radiance.ChatMessage{Role: "assistant", Content: reply}, nil
		}
		// A prompt written from an idea is that idea.
		if _, idea, ok := strings.Cut(messages[1].Content, "The idea: "); ok && len(messages) == 2 {
			reply, _ := json.Marshal(map[string]string{"label": "One", "prompt": "a picture of " + idea})
			return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
		}
		if written++; written > len(replies) {
			return radiance.ChatMessage{}, errors.New("no reply left")
		}
		return radiance.ChatMessage{Role: "assistant", Content: replies[written-1]}, nil
	})
	return s, a, asked
}

// compiling is a service whose text model names list where asked for ideas and writes each as write
// says, and what it was asked.
func compiling(t *testing.T, list []string, write func(idea string) string) (*Service, accounts.Account, func() [][]radiance.ChatMessage) {
	t.Helper()
	var mu sync.Mutex
	var asked [][]radiance.ChatMessage
	s, a := testService(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		mu.Lock()
		defer mu.Unlock()
		asked = append(asked, messages)
		if _, naming := ideastest.Reply(messages[0].Content); naming {
			return radiance.ChatMessage{Role: "assistant", Content: ideastest.Ideas(list...)}, nil
		}
		_, idea, _ := strings.Cut(messages[1].Content, "The idea: ")
		reply, _ := json.Marshal(map[string]string{"label": "One", "prompt": write(idea)})
		return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
	})
	return s, a, func() [][]radiance.ChatMessage {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
}

// offerLoRA connects s to a fake Radiance and gives its adapter a reviewed Library record.
func offerLoRA(t *testing.T, s *Service) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "key")
	if err := records.Import(t.Context(), s.Store, []records.Entry{
		{Kind: "loras", ID: radiancefake.Adapter, Name: "Soft Glow", Data: []byte(`{}`)},
	}); err != nil {
		t.Fatal(err)
	}
	// An imported record waits for review, and only reviewed LoRAs are suggested.
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE library_items SET reviewed_at=1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
