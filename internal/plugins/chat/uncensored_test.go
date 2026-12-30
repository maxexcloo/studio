package chat

import (
	"context"
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// uncensoredChat is a chat service whose cloud lists a writer and its uncensored version, with the
// account's access as given and, with on, the account preferring uncensored versions. asked lists each model asked to write.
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
	s.Store.SetModels(store.Models{Text: "cloud/writer"})
	versioned(t, s, "cloud/writer-uncensored")
	if on {
		if _, err := s.Store.PatchPreferences(t.Context(), a.ID, store.Preferences{WorkOverrides: store.WorkOverrides{PreferUncensored: &on}}); err != nil {
			t.Fatal(err)
		}
	}
	return s, a, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
}

// versioned has Library name version as cloud/writer's uncensored one.
func versioned(t *testing.T, s *service, version string) {
	t.Helper()
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'models','cloud/writer','Writer','',json_object('kind','chat','uncensoredVersion',?1),0,1)
			ON CONFLICT DO UPDATE SET data=excluded.data`, version)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// chooses has the account pick its own text model.
func chooses(t *testing.T, s *service, a store.Account, model string) {
	t.Helper()
	if _, err := s.Store.PatchPreferences(t.Context(), a.ID, store.Preferences{WorkOverrides: store.WorkOverrides{TextModel: &model}}); err != nil {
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
		if got, err := s.Writer(t.Context(), a, ""); err != nil || got != "cloud/talker" {
			t.Errorf("preferring uncensored %v, %q writes: %v", on, got, err)
		}
		if _, err := s.Assistant.Answer(s.WriteFor(t.Context(), a), s.Radiance, radiance.Listed(nil), nil, true); err != nil || !slices.Equal(asked(), []string{"cloud/talker"}) {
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
			if got, err := s.Writer(ctx, a, ""); err != nil || got != c.want {
				t.Errorf("a tool writes with %q %v, want %q", got, err, c.want)
			}
			if got, err := s.Writer(ctx, a, "cloud/talker"); err != nil || got != "cloud/talker" {
				t.Errorf("a named model became %q %v", got, err)
			}
			if made, err := s.createConversation(ctx, a, wire.NewConversation{}); err != nil || made.Model != c.want {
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
			if _, chore := s.choreModel(ctx, a, "cloud/talker"); (chore == "cloud/writer-uncensored") != (c.access && c.on) {
				t.Errorf("chores use %q", chore)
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
	if _, err := s.Chat(t.Context(), "cloud/talker", nil, nil, nil); err != nil {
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
	if got, err := s.TextModel(t.Context(), a, ""); err != nil || got != "cloud/writer" {
		t.Errorf("while it is out %q writes: %v", got, err)
	}
	versioned(t, s, "cloud/gone")
	if got, err := s.TextModel(t.Context(), a, ""); err != nil || got != "cloud/writer" {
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
	s.Assistant.Presets = s.Store.Preset
	presets := []store.ChatPreset{{Name: "Open", Model: "cloud/writer-uncensored", FallbackModel: "cloud/other-uncensored", Uncensored: true}}
	if _, err := s.Store.PatchPreferences(t.Context(), a.ID, store.Preferences{ChatPresets: &presets}); err != nil {
		t.Fatal(err)
	}
	chooses(t, s, a, "preset:own:Open")
	for _, want := range []string{"cloud/writer-uncensored", "cloud/other-uncensored"} {
		if got, err := s.TextModel(t.Context(), a, ""); err != nil || got != "preset:own:Open" {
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
	s.Assistant = &radiance.Assistant{}
	if got := s.OwnWriter(t.Context(), a).ID; got != "" {
		t.Fatalf("no model is chosen, yet %q writes", got)
	}
	chooses(t, s, a, radiancefake.ChatModel)
	if got := s.OwnWriter(t.Context(), a).ID; got != radiancefake.ChatModel {
		t.Fatalf("the chosen model is loaded, yet %q writes", got)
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
		if radiance.Job(ctx) == "ideas" {
			if text = `{"ideas":["a baker at dawn","a baker at dusk"]}`; planned.Add(1) == 1 {
				text = "no answer"
			}
		}
		return radiance.ChatMessage{Role: "assistant", Content: text}, nil
	}
	brief := sceneBrief{request: "people at work", unwanted: func(string) string { return "" }, wanted: ideas.Brief{Request: "people at work"}}
	if err := s.eachScene(t.Context(), a, wire.Conversation{ID: "c", Model: "cloud/talker"}, brief, 2, func(int, string) {}); err != nil {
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
	}{{"chat-prompts", 0}, {"ideas", 1}} {
		if p := got[i]; p.Kind != want.kind || p.Model != "cloud/talker" || p.Samples != 2 || p.RetryRate != want.retried ||
			!slices.Equal(p.Reasons, []store.ModelReason{store.ReasonNamed}) {
			t.Errorf("want %+v, got %+v", want, p)
		}
	}
}

// A Radiance model that has to load is waited for where a person chose it, as the account's text model,
// a chat's or the call's, but one of theirs that failed to load gives way to the cloud.
func TestAWriterThatHasToLoad(t *testing.T) {
	t.Parallel()
	own, chats := "own", "chat"
	for name, c := range map[string]struct {
		// by is who chose the model: the account's text model, a chat's or, empty, the call.
		by, state string
		out, none bool
		want      []string
		asked     bool
	}{
		"the account's": {by: own, asked: true},
		"failed":        {by: own, state: "failed", want: []string{"cloud/writer"}},
		"loading":       {by: own, state: "loading", asked: true},
		"named":         {asked: true},
		"a chat's":      {by: chats, asked: true},
		"no cloud":      {by: own, none: true, asked: true},
		"cloud out":     {by: own, out: true, asked: true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := uncensoredChat(t, false, false, func(string) error {
				if c.out {
					return &remote.Error{Status: 503}
				}
				return nil
			})
			if c.none {
				s.Cloud, s.Assistant = &plugin.Cloud{}, &radiance.Assistant{}
			}
			fake, requests := radiancefake.Counted(radiancefake.Cold(300*time.Millisecond, 10*time.Millisecond))
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if c.state == "" || r.URL.Path != "/v1/models" {
					fake.ServeHTTP(w, r)
					return
				}
				list := httptest.NewRecorder()
				fake.ServeHTTP(list, r)
				_, _ = io.WriteString(w, strings.ReplaceAll(list.Body.String(), `"state":"cold"`, `"state":"`+c.state+`"`))
			}))
			t.Cleanup(upstream.Close)
			s.Radiance = radiance.New(upstream.URL, "")
			var text string
			if c.by == own {
				text = radiancefake.ChatModel
			}
			if _, err := s.Store.PatchPreferences(t.Context(), a.ID, store.Preferences{WorkOverrides: store.WorkOverrides{TextModel: &text}}); err != nil {
				t.Fatal(err)
			}
			if c.by == chats {
				ctx, model := s.choreModel(t.Context(), a, radiancefake.ChatModel)
				if reply, err := s.Write(ctx, a, model, "Sum it up.", "a harbour"); err != nil || reply == "" {
					t.Fatalf("reply %q: %v", reply, err)
				}
			} else {
				draft, err := s.Assist(t.Context(), a, assistant.Input{Action: "rewrite", Model: radiancefake.ChatModel, Prompt: "a harbour"})
				if err != nil || draft.Text == "" {
					t.Fatalf("draft %+v: %v", draft, err)
				}
			}
			if got := asked(); !slices.Equal(got, c.want) {
				t.Errorf("the cloud was asked %v, want %v", got, c.want)
			}
			if got := requests.Load(); (got > 0) != c.asked {
				t.Errorf("Radiance was asked %d times", got)
			}
		})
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
	if _, err := s.Write(t.Context(), a, radiancefake.ChatModel, "Sum it up.", "a harbour"); err != nil {
		t.Fatal(err)
	}
	if got := asked(); !slices.Equal(got, []string{"cloud/writer"}) || requests.Load() != 0 {
		t.Errorf("the cloud was asked %v and Radiance %d times", got, requests.Load())
	}
}
