package chat

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// What the person keeps asking a generating chat to leave out becomes a rule its next reply is
// given; a chat that never made anything teaches nothing.
func TestChatLearnsRepeatedCorrections(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	systems := make(chan string, 16)
	turns := make(chan plugin.ChatTurn, 32)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		systems <- messages[0].Content
		return radiance.ChatMessage{Role: "assistant", Content: "Understood."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: s.Store, Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	s.Enabled, s.Core = func(id string) bool { return id == "taste" }, domains.New(tastes.Offers)
	changes := make(chan string, 8)
	publish := s.Publish
	s.Publish = func(account int64, kind string, value any) error {
		if kind != plugin.TasteChanged.Name() {
			return publish(account, kind, value)
		}
		changes <- kind
		return nil
	}
	ask := func(words string) string {
		t.Helper()
		say(t, s, a, turns, words)
		s.wg.Wait()
		return <-systems
	}

	for range 4 {
		ask("Don't use semicolons")
	}
	if got := ask("Hello"); strings.Contains(got, "semicolons") {
		t.Fatalf("a chat that never made anything taught Taste: %s", got)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,origin,origin_ref) VALUES (?,'image','m','{}','done',0,0,'chat','c')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, words := range []string{"A sailor, but no hats", "Stop adding hats!"} {
		if got := ask(words); strings.Contains(got, "Never include") {
			t.Fatalf("learnt too soon: %s", got)
		}
	}
	ask("Remove the hat")
	if got := ask("Another sailor"); !strings.Contains(got, "Never include these or anything equivalent, not even negated: hat") ||
		!strings.Contains(got, prompts.Dislikes) || !strings.Contains(got, "Once asked to follow their taste, keep it in force") || !strings.Contains(got, "What the person asks for in this chat wins over their taste.") {
		t.Fatalf("the chat wasn't given what it learnt: %s", got)
	}
	if len(changes) != 1 || <-changes != "taste.changed" {
		t.Error("Taste's screen should hear once, when the avoidance is learnt")
	}
}

// With Taste on in Chats, a chat is given the person's notes on their taste; otherwise not.
func TestChatTasteCarriesNotesWhereOn(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a := testChat(t, nil, func(string, any) {})
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: s.Store, Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	s.Enabled, s.Core = func(id string) bool { return id == "taste" }, domains.New(tastes.Offers)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,'Prefers denim in a quiet laundromat',0)", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for areas, want := range map[string]bool{`["dream"]`: false, `["chats","dream"]`: true} {
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.Exec(`INSERT INTO taste_profiles VALUES (?,json_object('likes',json_object('text','','refs',json('[]')),
				'dislikes',json_object('text','','refs',json('[]')),'areas',json(?))) ON CONFLICT DO UPDATE SET value=excluded.value`, a.ID, areas)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		got, err := s.TasteLines(ctx, a.ID, "chats")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(got, "Their note: Prefers denim in a quiet laundromat") != want {
			t.Errorf("areas %s gave %q", areas, got)
		}
	}
}
