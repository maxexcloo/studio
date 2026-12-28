package chat

import (
	"context"
	"database/sql"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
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
	s.Enabled, s.Taste = func(id string) bool { return id == "taste" }, tastes.Taste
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
		!strings.Contains(got, "What the person asks for in this chat wins over their taste.") {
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
	s.Enabled, s.Taste = func(id string) bool { return id == "taste" }, tastes.Taste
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
		got, err := s.taste(ctx, a.ID, "chats")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(got, "Their note: Prefers denim in a quiet laundromat") != want {
			t.Errorf("areas %s gave %q", areas, got)
		}
	}
}

func TestAnimateEnforcesNeverAndCarriesWritingTasteNotes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	replies := []string{
		`{"prompt":"A sailor in a wide hat walks down a sunlit pier."}`,
		`{"prompt":"A sailor walks down a sunlit pier as waves roll in."}`,
	}
	var asked [][]radiance.ChatMessage
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[min(len(asked), len(replies))-1]}, nil
	}, func(string, any) {})
	a.Role = store.Administrator
	a.Access.AllModels = true
	a.Access.Features["promptAssistant"] = true
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "fixture")
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: s.Store, Radiance: s.Radiance, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	s.Enabled, s.Taste = func(id string) bool { return id == "taste" }, tastes.Taste
	var mediaID int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO taste_profiles VALUES (?,json_object(
			'likes',json_object('text','','refs',json('[{"kind":"words","id":"cinematic","always":true}]')),
			'dislikes',json_object('text','','refs',json('[{"kind":"words","id":"hats","never":true},{"kind":"words","id":"music","never":true}]')),
			'areas',json('["writing"]')))`, a.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,'Prefer steady handheld motion',0)`, a.ID); err != nil {
			return err
		}
		return tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',512,512,0,'image/png','a sailor by the sea','m',0) RETURNING id`, a.ID).Scan(&mediaID)
	}); err != nil {
		t.Fatal(err)
	}

	// A prompt a chat writes with a Never word is refused; one the person typed runs.
	hatted := AnimateInput{IDs: []int64{mediaID}, GenerationModel: radiancefake.VideoModel, Prompt: "A sailor in a wide hat walks down a pier."}
	chat := queue.WithOrigin(ctx, store.Origin{Kind: "chat"}, "")
	if _, err := s.Animate(chat, a, hatted, false); plugin.Rule(err) != "taste" || !strings.Contains(err.Error(), `"hats"`) {
		t.Fatalf("a chat's prompt with a Never word should be refused: %v", err)
	}
	for name, ctx := range map[string]context.Context{"typed": ctx, "run from its card": tools.WithTyped(chat)} {
		if res, err := s.Animate(ctx, a, hatted, false); err != nil || len(res.Prompts) != 1 || res.Prompts[0].Prompt != hatted.Prompt {
			t.Fatalf("a prompt %s should run as it is: %+v %v", name, res, err)
		}
	}

	// An H3 manual prompt that omits Always and has non_diegetic_music: N/A is allowed.
	h3Clean := "integrated_multimodal_description: [Shot 1] The sailor shown in <Picture 1> steps forward.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	if res, err := s.Animate(ctx, a, AnimateInput{
		IDs:             []int64{mediaID},
		GenerationModel: radiancefake.VideoModel,
		Prompt:          h3Clean,
	}, false); err != nil || len(res.Prompts) != 1 || res.Prompts[0].Prompt != h3Clean {
		t.Fatalf("clean H3 manual prompt should be accepted: res=%+v err=%v", res, err)
	}

	// The motion writer receives writing Taste notes and retries automatically when a reply hits Never.
	res, err := s.Animate(ctx, a, AnimateInput{
		IDs:             []int64{mediaID},
		Model:           "cloud/talker",
		GenerationModel: radiancefake.VideoModel,
		Seconds:         5,
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(asked) != 2 || !strings.Contains(asked[0][0].Content, "Their note: Prefer steady handheld motion") ||
		!strings.Contains(asked[1][len(asked[1])-1].Content, `"hats"`) || res.Prompts[0].Error != "" ||
		res.Prompts[0].Prompt != "A sailor walks down a sunlit pier as waves roll in." {
		t.Fatalf("Animate writer should pass notes and rewrite on Never: asked=%d res=%+v", len(asked), res)
	}
}
