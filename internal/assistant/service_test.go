package assistant

import (
	"context"
	"database/sql"
	"io/fs"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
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
func testService(t *testing.T, converse func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error)) (*Service, store.Account) {
	t.Helper()
	db := newStore(t)
	a := store.Account{Access: store.Access{Features: map[string]bool{"cloudModels": true}}}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID)
	}); err != nil {
		t.Fatal(err)
	}
	listed := []radiance.Model{{ID: "cloud/talker"}}
	listed[0].Capabilities.Chat, listed[0].Capabilities.Tools = true, true
	s := New(plugin.Services{Store: db, Context: t.Context(), Enabled: func(string) bool { return false },
		Assistant: &radiance.Assistant{Model: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) { return "{}", nil }},
		Publish:   func(int64, string, any) error { return nil },
		Cloud: &plugin.Cloud{
			Models:   func(context.Context) ([]radiance.Model, error) { return listed, nil },
			Converse: converse}})
	t.Cleanup(s.wg.Wait)
	return s, a
}

// replying is a service whose writer gives each reply in turn, and the messages it was asked with.
func replying(t *testing.T, replies ...string) (*Service, store.Account, *[][]radiance.ChatMessage) {
	t.Helper()
	asked := &[][]radiance.ChatMessage{}
	s, a := testService(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		*asked = append(*asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(*asked)-1]}, nil
	})
	return s, a, asked
}

// offerLoRA connects s to a fake Radiance and gives its adapter a reviewed Library record.
func offerLoRA(t *testing.T, s *Service) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "key")
	if err := library.Import(t.Context(), s.Store, []library.Entry{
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
