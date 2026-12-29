package chat_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/store"
)

// workIdeas are what each of three pictures of people at work shows.
var workIdeas = []string{"a welder of 60 mends a trawler's hull in a dry dock", "a baker of 25 scores loaves in a cellar bakery", "a surveyor of 40 levels a tripod on a dam"}

// ideasScript plans workIdeas for three pictures of people at work, each written by show.
func ideasScript(show func(idea string, again bool) string) *script {
	return &script{
		plan: func(_, _ string, _ <-chan struct{}) string {
			out, _ := json.Marshal(map[string][]string{"ideas": workIdeas})
			return string(out)
		},
		show: show,
		reply: func(round int, _ []said, st *stream) {
			if round > 0 {
				st.text("Queued.")
				return
			}
			st.call("one", generateArgs(map[string]any{"prompt": "People at work", "scenes": 3}))
			st.end()
		},
	}
}

// Through the cloud gateway, each picture's writer is sent the instructions they all share, and in the
// user message the request, then its own drawn choices and idea, last.
func TestChatsWritersAreSentTheirIdeaWithTheRequest(t *testing.T) {
	t.Setenv("STUDIO_TEST_CLOUD", "gateway-key")
	s := ideasScript(func(idea string, _ bool) string { return "Seen up close, " + idea + "." })
	url := s.serve(t)
	f := apitest.PluginStudioIn(t, t.TempDir(), url, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "cloud": {Enabled: true, Settings: map[string]any{
			"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": url, "api-key-env": "STUDIO_TEST_CLOUD"}}}})
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"cloud/fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Pictures of people at work"}`, nil, 202).Body.Close()
	settled(t, f, path)
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.written) != 3 || len(s.again) > 0 {
		t.Fatalf("%d writers were asked, and %d again", len(s.written), len(s.again))
	}
	var shown []string
	for i, sent := range s.written {
		if s.asked[i] != "Bearer gateway-key fixture-chat" {
			t.Errorf("a writer was asked as %q, not through the gateway", s.asked[i])
		}
		if len(sent) != 2 || sent[0].Role != "system" || sent[1].Role != "user" {
			t.Fatalf("a writer was sent %+v", sent)
		}
		if sent[0].Content != s.written[0][0].Content || strings.Contains(sent[0].Content, "lighting: ") {
			t.Errorf("the instructions hold something of one picture's own: %s", sent[0].Content)
		}
		lines := strings.Split(sent[1].Content, "\n")
		if len(lines) != 3 || !strings.HasSuffix(lines[0], ": People at work") || !strings.HasPrefix(lines[1], "Drawn choices for this picture: lighting: ") {
			t.Fatalf("a writer was asked %q", sent[1].Content)
		}
		_, idea, _ := strings.Cut(lines[2], ": ")
		shown = append(shown, idea)
	}
	if slices.Sort(shown); !slices.Equal(shown, slices.Sorted(slices.Values(workIdeas))) {
		t.Errorf("the writers were given %q", shown)
	}
}

// A prompt that plainly passes over its idea is asked for once more, naming it. The first stands where
// the second can't be used, and whatever the second shows is taken.
func TestChatAsksAgainForAPromptThatPassesOverItsIdea(t *testing.T) {
	t.Parallel()
	const bench = "One person absorbed in their work at a worn wooden bench."
	for name, test := range map[string]struct{ second, want string }{
		"follows it":     {"A welder kneels under a trawler, sparks lighting the hull.", "A welder kneels under a trawler, sparks lighting the hull."},
		"still does not": {"Somebody busy at a long table by a window.", "Somebody busy at a long table by a window."},
		"empty":          {"", bench},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := ideasScript(func(idea string, again bool) string {
				switch {
				case idea != workIdeas[0]:
					return "Seen up close, " + idea + "."
				case again:
					return test.second
				}
				return bench
			})
			f := batchStudio(t, t.TempDir(), s.serve(t))
			settled(t, f, ask(t, f))
			if got := promptsOf(jobsOf(t, f)); len(got) != 3 || !slices.Contains(got, test.want) {
				t.Errorf("queued %q, want %q among them", got, test.want)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if len(s.again) == 0 || !strings.Contains(s.again[0], workIdeas[0]) || test.second != "" && len(s.again) != 1 {
				t.Errorf("asked again with %q", s.again)
			}
		})
	}
}

// A picture's Prompt History goes from the chat's request by its idea to the prompt written from it.
func TestAPicturesIdeaIsAStepOfItsPromptHistory(t *testing.T) {
	t.Parallel()
	s := ideasScript(func(idea string, _ bool) string { return "Seen up close, " + idea + "." })
	f := batchStudio(t, t.TempDir(), s.serve(t))
	settled(t, f, ask(t, f))
	var ids []int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), "SELECT id FROM jobs")
		if err != nil {
			return err
		}
		ids, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	}); err != nil || len(ids) != 3 {
		t.Fatalf("jobs %v: %v", ids, err)
	}
	for _, id := range ids {
		h, err := f.DB.JobPromptHistory(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		if h = h.Before(); len(h) != 3 {
			t.Fatalf("job %d took %+v", id, h)
		}
		idea := h[1].Prompt
		got := []string{}
		for _, step := range h {
			got = append(got, fmt.Sprint(step.Step, "|", step.Model, "|", step.Prompt))
		}
		want := []string{"chat|fixture-chat|People at work", "idea|fixture-chat|" + idea, "written|fixture-chat|Seen up close, " + idea + "."}
		if !slices.Contains(workIdeas, idea) || !slices.Equal(got, want) {
			t.Errorf("job %d took %q, want %q", id, got, want)
		}
	}
}

// Standing instructions saved in a reply hold for the scenes the same reply then asks for.
func TestScenesKeepToInstructionsSavedInTheirReply(t *testing.T) {
	t.Parallel()
	const standing = "Only realistic photos of women"
	s := ideasScript(func(idea string, _ bool) string { return "Seen up close, " + idea + "." })
	generate := s.reply
	s.reply = func(round int, sent []said, st *stream) {
		if round == 0 {
			st.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "keep", "type": "function",
				"function": map[string]string{"name": "standing_instructions", "arguments": `{"instructions":"` + standing + `"}`}}}}, "")
			st.end()
			return
		}
		generate(round-1, sent, st)
	}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	settled(t, f, ask(t, f))
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.written) != 3 {
		t.Fatalf("%d writers were asked", len(s.written))
	}
	for _, sent := range s.written {
		if !strings.Contains(sent[1].Content, standing) {
			t.Errorf("a writer was asked %q", sent[1].Content)
		}
	}
}
