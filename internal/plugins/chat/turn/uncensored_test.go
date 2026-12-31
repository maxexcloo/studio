package turn

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// uncensoredChat is a chat service as chattest.Uncensored makes one.
func uncensoredChat(t *testing.T, access, on bool, fail func(model string) error) (*Service, accounts.Account, func() []string) {
	t.Helper()
	shared, a, asked := chattest.Uncensored(t, access, on, fail)
	s := newService(shared)
	t.Cleanup(s.wait)
	return s, a, asked
}

// chooses has the account pick its own text model.
func chooses(t *testing.T, s *Service, a accounts.Account, model string) {
	t.Helper()
	if _, err := s.Store.Settings.PatchPreferences(t.Context(), a.ID, settings.Preferences{WorkOverrides: settings.WorkOverrides{TextModel: &model}}); err != nil {
		t.Fatal(err)
	}
}

// An account's own text model goes before Studio's, which never comes to its uncensored version over
// it, and Studio's own writing for a person uses it too.
func TestAnAccountsTextModelGoesBeforeStudios(t *testing.T) {
	t.Parallel()
	for _, on := range []bool{false, true} {
		s, a, asked := uncensoredChat(t, true, on, nil)
		chooses(t, s, a, "cloud/talker")
		if got, err := s.Texts().TextModel(t.Context(), a, ""); err != nil || got != "cloud/talker" {
			t.Errorf("preferring uncensored %v, %q writes: %v", on, got, err)
		}
		if _, err := s.Assistant.Answer(s.WriteFor(t.Context(), a), s.Radiance, choosing.Listed(nil), nil, true); err != nil || !slices.Equal(asked(), []string{"cloud/talker"}) {
			t.Errorf("Studio's writing asked %v: %v", asked(), err)
		}
	}
}

// Studio's own writing and new chats use the text model's uncensored version only with access and
// where the account prefers it; a model someone named never changes.
func TestUncensoredTextModel(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		access, on bool
		want       string
	}{
		"on with access":    {true, true, "cloud/writer-uncensored"},
		"off with access":   {true, false, "cloud/writer"},
		"on without access": {false, true, "cloud/writer"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			s, a, asked := uncensoredChat(t, c.access, c.on, nil)
			if got, err := s.Texts().TextModel(ctx, a, ""); err != nil || got != c.want {
				t.Errorf("a tool writes with %q %v, want %q", got, err, c.want)
			}
			if got, err := s.Texts().TextModel(ctx, a, "cloud/talker"); err != nil || got != "cloud/talker" {
				t.Errorf("a named model became %q %v", got, err)
			}
			if made, err := s.Create(ctx, a, wire.NewConversation{}); err != nil || made.Model != c.want {
				t.Errorf("a new chat answers on %q %v", made.Model, err)
			}
			if _, err := s.Assist(ctx, a, assistant.Input{Action: "rewrite", Model: "cloud/talker", Prompt: "a harbour"}); err != nil {
				t.Fatal(err)
			}
			if got := asked(); !slices.Equal(got, []string{"cloud/talker"}) {
				t.Errorf("a named writer's rewrite asked %v", got)
			}
			var harbour int64
			err := s.Store.Write(ctx, func(tx *sql.Tx) error {
				if _, err := tx.ExecContext(ctx, "UPDATE chat_conversations SET title_auto=1 WHERE id='c'"); err != nil {
					return err
				}
				if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
					VALUES (?,'video','x',1,1,0,'video/mp4','a harbour','m',0) RETURNING id`, a.ID).Scan(&harbour); err != nil {
					return err
				}
				_, err := conversations.AppendMessages(ctx, tx, wire.Conversation{ID: "c", Turn: "t"}, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Harbour"}})
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			s.title(ctx, a, wire.Conversation{ID: "c", Model: "cloud/talker"}, "Done.")
			if _, err := s.Assist(ctx, a, assistant.Input{Action: "next-steps", Model: "cloud/talker", MediaID: harbour}); err != nil {
				t.Fatal(err)
			}
			if got := asked()[1:]; !slices.Equal(got, []string{c.want, c.want}) {
				t.Errorf("a title and next steps asked %v, want %s", got, c.want)
			}
			out, err := s.ServeModels(ctx, a, struct{}{})
			if err != nil || out.Default != c.want || out.Automatic != c.want {
				t.Errorf("listed default %q, automatic %q: %v", out.Default, out.Automatic, err)
			}
		})
	}
}

// A chat's own turn stays on the model its person chose.
func TestUncensoredTextModelLeavesChatsAlone(t *testing.T) {
	t.Parallel()
	s, a, asked := uncensoredChat(t, true, true, nil)
	if _, err := s.Texts().Chat(t.Context(), "cloud/talker", nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if got := asked(); !slices.Equal(got, []string{"cloud/talker"}) {
		t.Fatalf("the chat of %d asked %v", a.ID, got)
	}
}

// An uncensored model that is out rests, and the usual one writes.
func TestUncensoredTextModelFallsBack(t *testing.T) {
	t.Parallel()
	for name, out := range map[string]error{
		"gateway":  &remote.Error{Status: 503},
		"upstream": &radiance.HTTPError{Status: http.StatusTooManyRequests},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := uncensoredChat(t, true, true, func(model string) error {
				if strings.HasSuffix(model, "-uncensored") {
					return out
				}
				return nil
			})
			draft, err := s.Assist(t.Context(), a, assistant.Input{Action: "rewrite", Model: "cloud/writer-uncensored", Prompt: "a harbour"})
			if err != nil || draft.Text == "" {
				t.Fatalf("draft %+v: %v", draft, err)
			}
			if got := asked(); !slices.Equal(got, []string{"cloud/writer-uncensored", "cloud/writer"}) {
				t.Fatalf("asked %v", got)
			}
		})
	}
}

// One that is gone gives way to the standard text model, and so does one that is out, until it rests.
func TestUncensoredTextModelGivesWay(t *testing.T) {
	t.Parallel()
	s, a, _ := uncensoredChat(t, true, true, nil)
	if !s.Assistant.Rest("cloud/writer-uncensored", &remote.Error{Status: 503}) {
		t.Fatal("the outage didn't rest it")
	}
	if got, err := s.Texts().TextModel(t.Context(), a, ""); err != nil || got != "cloud/writer" {
		t.Errorf("while it is out %q writes: %v", got, err)
	}
	chattest.Versioned(t, s.Store, "cloud/gone")
	if got, err := s.Texts().TextModel(t.Context(), a, ""); err != nil || got != "cloud/writer" {
		t.Errorf("without it %q writes: %v", got, err)
	}
	if got := s.OwnWriter(t.Context(), a).ID; got != "" {
		t.Errorf("a model that is gone is ready as %q", got)
	}
}

// A preset can be the account's text model, writing with its fallback while its own model is out.
func TestAPresetIsTheAccountsTextModel(t *testing.T) {
	t.Parallel()
	s, a, _ := uncensoredChat(t, true, false, nil)
	s.Assistant.Presets = s.Store.Settings.Preset
	presets := []settings.ChatPreset{{Name: "Open", Model: "cloud/writer-uncensored", FallbackModel: "cloud/other-uncensored", Uncensored: true}}
	if _, err := s.Store.Settings.PatchPreferences(t.Context(), a.ID, settings.Preferences{ChatPresets: &presets}); err != nil {
		t.Fatal(err)
	}
	chooses(t, s, a, "preset:own:Open")
	for _, want := range []string{"cloud/writer-uncensored", "cloud/other-uncensored"} {
		if got, err := s.Texts().TextModel(t.Context(), a, ""); err != nil || got != "preset:own:Open" {
			t.Errorf("%q writes: %v", got, err)
		}
		if got := s.OwnWriter(t.Context(), a); got.ID != want || got.Named() != "preset:own:Open" {
			t.Errorf("%s writes as %q, want %s", got.ID, got.Named(), want)
		}
		s.Assistant.Rest(want, &remote.Error{Status: 503})
	}
	if got := s.OwnWriter(t.Context(), a); got.ID != "" {
		t.Errorf("with both out %q writes", got.ID)
	}
}

// Without a cloud, the account's own text model on Radiance writes.
func TestAnAccountsTextModelOnRadiance(t *testing.T) {
	t.Parallel()
	s, a, _ := uncensoredChat(t, true, false, nil)
	s.Assistant = &choosing.Assistant{}
	if got := s.OwnWriter(t.Context(), a).ID; got != "" {
		t.Fatalf("no model is chosen, yet %q writes", got)
	}
	chooses(t, s, a, radiancefake.ChatModel)
	if got := s.OwnWriter(t.Context(), a).ID; got != radiancefake.ChatModel {
		t.Fatalf("the chosen model is loaded, yet %q writes", got)
	}
}

// Work Studio picks a cold Radiance model for with only its ID, such as a summary, leaves it too.
func TestASummaryLeavesAColdModelUnasked(t *testing.T) {
	t.Parallel()
	s, a, asked := uncensoredChat(t, false, false, nil)
	fake, requests := radiancefake.Counted(radiancefake.Cold(time.Hour, 10*time.Millisecond))
	upstream := httptest.NewServer(fake)
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	if _, err := s.Texts().Write(t.Context(), a, radiancefake.ChatModel, "Sum it up.", "a harbour"); err != nil {
		t.Fatal(err)
	}
	if got := asked(); !slices.Equal(got, []string{"cloud/writer"}) || requests.Load() != 0 {
		t.Errorf("the cloud was asked %v and Radiance %d times", got, requests.Load())
	}
}
