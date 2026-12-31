package writer

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Chore routes mechanical chores off a cloud conversation model onto an idle resident local
// model when free, else the configured assistant model, while keeping a local conversation model.
func TestChoreModelRouting(t *testing.T) {
	t.Parallel()
	fleetBusy := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"qwen-local","capabilities":{"chat":true},"state":"resident"}]}`)
		case "/admin/fleet":
			if fleetBusy {
				fmt.Fprint(w, `{"models":[{"id":"flux","state":"resident","in_flight":1}]}`)
			} else {
				fmt.Fprint(w, `{"models":[{"id":"qwen-local","state":"resident","in_flight":0}]}`)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	shared, a := chattest.New(t, nil, func(string, any) {})
	s := testWriter(shared)
	a.Access.AllModels = true
	s.Radiance = radiance.New(srv.URL, "")
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		talker := radiance.Model{ID: "cloud/talker"}
		talker.Capabilities.Chat, talker.Capabilities.Tools = true, true
		writer := radiance.Model{ID: "cloud/writer"}
		writer.Capabilities.Chat = true
		return []radiance.Model{talker, writer}, nil
	}

	if _, got := s.Texts().Chore(t.Context(), a, "qwen-local"); got != "qwen-local" {
		t.Fatalf("local conversation model: got %q, want qwen-local", got)
	}
	if _, got := s.Texts().Chore(t.Context(), a, "cloud/talker"); got != "qwen-local" {
		t.Fatalf("idle resident local model: got %q, want qwen-local", got)
	}
	fleetBusy = true
	s.Radiance = radiance.New(srv.URL, "")
	if _, got := s.Texts().Chore(t.Context(), a, "cloud/talker"); got != "cloud/writer" {
		t.Fatalf("busy fleet fallback to assistant model: got %q, want cloud/writer", got)
	}
}

// Chores go to the uncensored version of Studio's writer only for an account that may use it and prefers it.
func TestChoresKeepToTheAccountsVersions(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct{ access, on bool }{
		"on with access": {true, true}, "off with access": {true, false}, "on without access": {false, true},
	} {
		shared, a, _ := chattest.Uncensored(t, c.access, c.on, nil)
		if _, chore := testWriter(shared).Texts().Chore(t.Context(), a, "cloud/talker"); (chore == "cloud/writer-uncensored") != (c.access && c.on) {
			t.Errorf("%s: chores use %q", name, chore)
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
			shared, a, asked := chattest.Uncensored(t, false, false, func(string) error {
				if c.out {
					return &remote.Error{Status: 503}
				}
				return nil
			})
			s := testWriter(shared)
			if c.none {
				s.Cloud, s.Assistant = &plugin.Cloud{}, &choosing.Assistant{}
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
			if _, err := s.Store.Settings.PatchPreferences(t.Context(), a.ID, settings.Preferences{WorkOverrides: settings.WorkOverrides{TextModel: &text}}); err != nil {
				t.Fatal(err)
			}
			if c.by == chats {
				ctx, model := s.Texts().Chore(t.Context(), a, radiancefake.ChatModel)
				if reply, err := s.Texts().Write(ctx, a, model, "Sum it up.", "a harbour"); err != nil || reply == "" {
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
