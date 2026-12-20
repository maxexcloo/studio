package chat

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
)

// What the person keeps asking a generating chat to leave out becomes a rule its next reply is
// given; a chat that makes nothing teaches nothing.
func TestChatLearnsRepeatedCorrections(t *testing.T) {
	ctx := t.Context()
	systems := make(chan string, 16)
	turns := make(chan map[string]string, 32)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		systems <- messages[0].Content
		return radiance.ChatMessage{Role: "assistant", Content: "Understood."}, nil
	}, func(kind string, value any) {
		if kind == "turn" {
			turns <- value.(map[string]string)
		}
	})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	s.Enabled = func(id string) bool { return id == "taste" }
	changes := make(chan string, 8)
	s.PublishCore = func(_ int64, kind string, _ any) error { changes <- kind; return nil }
	ask := func(words string, gen generation) string {
		t.Helper()
		say(t, s, a, turns, words, gen)
		s.wg.Wait()
		return <-systems
	}

	making := generation{Allowed: true}
	for range 4 {
		ask("Don't use semicolons", making)
	}
	if got := ask("Hello", making); strings.Contains(got, "semicolons") {
		t.Fatalf("a chat that never made anything taught Taste: %s", got)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,origin,origin_ref) VALUES (?,'image','m','{}','done',0,0,'chat','c')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ask("A sailor, but no hats", generation{})
	for _, words := range []string{"A sailor, but no hats", "Stop adding hats!"} {
		if got := ask(words, making); strings.Contains(got, "Never include") {
			t.Fatalf("learnt too soon: %s", got)
		}
	}
	ask("Remove the hat", making)
	if got := ask("Another sailor", making); !strings.Contains(got, "Never include these or anything equivalent: hat") ||
		!strings.Contains(got, "What the person asks for in this chat wins over their taste.") {
		t.Fatalf("the chat wasn't given what it learnt: %s", got)
	}
	if len(changes) != 1 || <-changes != "taste.changed" {
		t.Error("Taste's screen should hear once, when the avoidance is learnt")
	}
}
