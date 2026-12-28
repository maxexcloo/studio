package chat

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// uncensoredChat is a chat service whose cloud lists a writer and its uncensored version, with the
// account's access and Uncensored Writing as given. asked lists each model asked to write.
func uncensoredChat(t *testing.T, access, on bool, fail func(model string) error) (*service, store.Account, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	answer := func(model string) (string, error) {
		mu.Lock()
		asked = append(asked, model)
		mu.Unlock()
		if fail != nil {
			if err := fail(model); err != nil {
				return "", err
			}
		}
		return `{"text":"A quiet harbour at dawn","title":"Harbour Dawn","motion":[],"steps":[{"label":"Warm Dusk","brief":"Low sun","request":"Relight it at dusk."}]}`, nil
	}
	s, a := testChat(t, func(_ context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		text, err := answer(model)
		return radiance.ChatMessage{Role: "assistant", Content: text}, err
	}, func(string, any) {})
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	models := func(context.Context) ([]radiance.Model, error) {
		var out []radiance.Model
		for _, id := range []string{"cloud/other-uncensored", "cloud/talker", "cloud/writer", "cloud/writer-uncensored"} {
			m := radiance.Model{ID: id}
			m.Capabilities.Chat = true
			out = append(out, m)
		}
		return out, nil
	}
	s.Cloud.Models = models
	s.Assistant = &radiance.Assistant{Model: "cloud/writer", CloudModels: models,
		CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) { return answer(model) }}
	a.Access.AllModels = true
	a.Access.Features = map[string]bool{"cloudModels": true, "promptAssistant": true, "uncensoredModels": access}
	if _, err := s.Store.PatchPreferences(t.Context(), a.ID, store.Preferences{UncensoredWriting: &on}); err != nil {
		t.Fatal(err)
	}
	return s, a, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
}

// Studio's own writing uses the uncensored model only with both access and the setting; a model
// someone named, and a new chat's, never change.
func TestUncensoredWriting(t *testing.T) {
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
			if got, err := s.writer(ctx, a, ""); err != nil || got != c.want {
				t.Errorf("a tool writes with %q %v, want %q", got, err, c.want)
			}
			if got, err := s.writer(ctx, a, "cloud/talker"); err != nil || got != "cloud/talker" {
				t.Errorf("a named model became %q %v", got, err)
			}
			if made, err := s.createConversation(ctx, a, newConversation{}); err != nil || made.Model != "cloud/writer" {
				t.Errorf("a new chat answers on %q %v", made.Model, err)
			}
			if _, err := s.assist(ctx, a, assistantInput{Action: "rewrite", Model: "cloud/talker", Prompt: "a harbour"}); err != nil {
				t.Fatal(err)
			}
			if got := asked(); !slices.Equal(got, []string{"cloud/talker"}) {
				t.Errorf("a named writer's rewrite asked %v", got)
			}
			err := s.Store.Write(ctx, func(tx *sql.Tx) error {
				if _, err := tx.ExecContext(ctx, "UPDATE chat_conversations SET title_auto=1 WHERE id='c'"); err != nil {
					return err
				}
				_, err := appendMessages(ctx, tx, Conversation{ID: "c", Turn: "t"}, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Harbour"}})
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			s.title(ctx, a, Conversation{ID: "c", Model: "cloud/talker"}, "Done.")
			if _, err := s.writeNextSteps(ctx, a, store.Media{ID: 1, Kind: "video", Prompt: "a harbour"}, savedKey{account: a.ID, media: 1}, 0, "", true); err != nil {
				t.Fatal(err)
			}
			if got := asked()[1:]; !slices.Equal(got, []string{c.want, c.want}) {
				t.Errorf("a title and next steps asked %v, want %s", got, c.want)
			}
			if _, chore := s.choreModel(ctx, a, "cloud/talker"); (chore == "cloud/writer-uncensored") != (c.access && c.on) {
				t.Errorf("chores use %q", chore)
			}
			out, err := s.models(ctx, a, struct{}{})
			if err != nil || out.Default != "cloud/writer" || (out.Uncensored == "cloud/writer-uncensored") != c.access {
				t.Errorf("listed default %q, uncensored %q: %v", out.Default, out.Uncensored, err)
			}
		})
	}
}

// A chat's own turn stays on the model its person chose.
func TestUncensoredWritingLeavesChatsAlone(t *testing.T) {
	t.Parallel()
	s, a, asked := uncensoredChat(t, true, true, nil)
	if _, err := s.chat(t.Context(), "cloud/talker", nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if got := asked(); !slices.Equal(got, []string{"cloud/talker"}) {
		t.Fatalf("the chat of %d asked %v", a.ID, got)
	}
}

// An uncensored model that is out rests, and the usual one writes.
func TestUncensoredWritingFallsBack(t *testing.T) {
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
			draft, err := s.assist(t.Context(), a, assistantInput{Action: "rewrite", Model: "cloud/writer-uncensored", Prompt: "a harbour"})
			if err != nil || draft.Text == "" {
				t.Fatalf("draft %+v: %v", draft, err)
			}
			if got := asked(); !slices.Equal(got, []string{"cloud/writer-uncensored", "cloud/writer"}) {
				t.Fatalf("asked %v", got)
			}
		})
	}
}

// Without a cloud, a loaded Radiance model marked uncensored writes.
func TestUncensoredWritingOnRadiance(t *testing.T) {
	t.Parallel()
	s, a, _ := uncensoredChat(t, true, true, nil)
	s.Assistant = &radiance.Assistant{}
	if got := s.UncensoredWriter(t.Context(), a).ID; got != "" {
		t.Fatalf("no model is marked, yet %q writes", got)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO restricted_models(model) VALUES (?)", radiancefake.ChatModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := s.UncensoredWriter(t.Context(), a).ID; got != radiancefake.ChatModel {
		t.Fatalf("the marked model is loaded, yet %q writes", got)
	}
}

// A batch's plan is a call of its own job, tried again apart from the prompts written from it, and
// both keep why their model was chosen.
func TestScenesKeepWhyTheirModelWasChosen(t *testing.T) {
	t.Parallel()
	s, a, _ := uncensoredChat(t, true, true, nil)
	var planned atomic.Int32
	s.Cloud.Converse = func(ctx context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		ctx, done := radiance.Asking(ctx, model)
		defer done()
		radiance.Record(ctx, s.Store, store.ModelSample{Model: model, Provider: store.ProviderCloud, Kind: radiance.Job(ctx), Succeeded: true})
		text := `{"prompt":"a baker at dawn"}`
		if radiance.Job(ctx) == "chat-plan" {
			if text = `{"ideas":["a baker","a potter"]}`; planned.Add(1) == 1 {
				text = "no answer"
			}
		}
		return radiance.ChatMessage{Role: "assistant", Content: text}, nil
	}
	brief := sceneBrief{request: "people at work", unwanted: func(string) string { return "" }, open: make([]prompts.Open, 2)}
	if err := s.eachScene(t.Context(), a, Conversation{ID: "c", Model: "cloud/talker"}, brief, 2, func(int, string) {}); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	s.Store.KeepSamples(ctx)
	got, err := s.Store.Performance(t.Context(), 30)
	if err != nil || len(got) != 2 {
		t.Fatalf("want the plan and the prompts, got %+v: %v", got, err)
	}
	for i, want := range []struct {
		kind    string
		retried float64
	}{{"chat-plan", 1}, {"chat-prompts", 0}} {
		if p := got[i]; p.Kind != want.kind || p.Model != "cloud/writer-uncensored" || p.Samples != 2 || p.RetryRate != want.retried ||
			!slices.Equal(p.Reasons, []store.ModelReason{store.ReasonUncensored}) {
			t.Errorf("want %+v, got %+v", want, p)
		}
	}
}

// A Radiance model that has to load gives way to the cloud where Studio chose it, but one someone
// named to write with, and one while the cloud is out, is waited for.
func TestAWriterThatHasToLoad(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		text, model string
		out         bool
		want        []string
	}{
		"Studio's own": {radiancefake.ChatModel, radiancefake.ChatModel, false, []string{"cloud/writer"}},
		"named":        {"", radiancefake.ChatModel, false, nil},
		"cloud out":    {radiancefake.ChatModel, radiancefake.ChatModel, true, []string{"cloud/writer"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := uncensoredChat(t, false, false, func(string) error {
				if c.out {
					return &remote.Error{Status: 503}
				}
				return nil
			})
			upstream := httptest.NewServer(radiancefake.Cold(300*time.Millisecond, 10*time.Millisecond))
			t.Cleanup(upstream.Close)
			s.Radiance = radiance.New(upstream.URL, "")
			if _, err := s.Store.PatchPreferences(t.Context(), a.ID, store.Preferences{TextModel: &c.text}); err != nil {
				t.Fatal(err)
			}
			draft, err := s.assist(t.Context(), a, assistantInput{Action: "rewrite", Model: c.model, Prompt: "a harbour"})
			if err != nil || draft.Text == "" {
				t.Fatalf("draft %+v: %v", draft, err)
			}
			if got := asked(); !slices.Equal(got, c.want) {
				t.Errorf("the cloud was asked %v, want %v", got, c.want)
			}
		})
	}
}
