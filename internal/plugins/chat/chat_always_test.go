package chat_test

import (
	"database/sql"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Every scene of a batch queues with what Taste always includes, though Taste is off for Chats: its
// writer is asked once more for a prompt without it, and Studio adds it where the second lacks it too.
func TestScenesIncludeWhatTasteAlwaysDoes(t *testing.T) {
	t.Parallel()
	const phrase = "eye-level camera"
	for name, test := range map[string]struct {
		second func(idea string) string
		want   func(idea string) string
		steps  []provenance.PromptStepKind
	}{
		"the writer adds it": {
			func(idea string) string { return "Seen by an eye-level camera, " + idea + "." },
			func(idea string) string { return "Seen by an eye-level camera, " + idea + "." },
			[]provenance.PromptStepKind{provenance.StepChat, provenance.StepIdea, provenance.StepWritten}},
		"Studio adds it": {
			func(idea string) string { return "Seen up close, " + idea + "." },
			func(idea string) string { return "Seen up close, " + idea + ", " + phrase },
			[]provenance.PromptStepKind{provenance.StepChat, provenance.StepIdea, provenance.StepWritten, provenance.StepTaste}},
		"the second try is unusable": {
			func(string) string { return "" },
			func(idea string) string { return "At first, " + idea + ", " + phrase },
			[]provenance.PromptStepKind{provenance.StepChat, provenance.StepIdea, provenance.StepWritten, provenance.StepTaste}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := ideasScript(func(idea string, again bool) string {
				if again {
					return test.second(idea)
				}
				return "At first, " + idea + "."
			})
			f := apitest.PluginStudioIn(t, t.TempDir(), s.serve(t), map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}, "taste": taste.Plugin{}},
				map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: true}})
			apitest.Exec(t, f, `INSERT INTO taste_profiles VALUES (1,'{"likes":{"text":"","refs":[{"kind":"words","id":"`+phrase+`","always":true}]},"dislikes":{"text":"","refs":[]},"areas":["dream"]}')`)
			settled(t, f, ask(t, f))
			var want []string
			for _, idea := range workIdeas {
				want = append(want, test.want(idea))
			}
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(slices.Sorted(slices.Values(got)), slices.Sorted(slices.Values(want))) {
				t.Fatalf("queued %q, want %q", got, want)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if len(s.again) != len(workIdeas) || !strings.Contains(s.again[0], `"`+phrase+`"`) {
				t.Errorf("asked again with %q", s.again)
			}
			if system := s.written[0][0].Content; !strings.Contains(system, phrase) || strings.Contains(system, "Lean toward what they like") {
				t.Errorf("with Taste off for Chats a writer was told %s", system)
			}
			var id int64
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error { return tx.QueryRow("SELECT min(id) FROM jobs").Scan(&id) }); err != nil {
				t.Fatal(err)
			}
			h, err := f.DB.Jobs.JobPromptHistory(t.Context(), 1, id)
			if err != nil {
				t.Fatal(err)
			}
			var steps []provenance.PromptStepKind
			for _, step := range h.Before() {
				steps = append(steps, step.Step)
			}
			if !slices.Equal(steps, test.steps) {
				t.Errorf("the prompt took %q, want %q", steps, test.steps)
			}
		})
	}
}

// A word Taste always includes that the request goes against stays out of a batch's prompts, a reworded one's
// too, and is still asked of one that doesn't say so.
func TestABatchLeavesOutWhatItsRequestGoesAgainst(t *testing.T) {
	t.Parallel()
	const phrase = "eye-level camera"
	for name, test := range map[string]struct {
		aside []string
		want  []string
	}{
		"set aside": {[]string{phrase}, []string{pictures[0], pictures[2]}},
		"kept":      {nil, []string{pictures[2] + ", " + phrase}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
				reword: func(string, <-chan struct{}) string { return pictures[2] },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(map[string]any{"set_aside": append(slices.Clone(test.aside), "nothing of theirs"), "prompts": []string{pictures[0], pictures[0]}}))
					st.end()
				},
			}
			f := apitest.PluginStudioIn(t, t.TempDir(), s.serve(t), map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}, "taste": taste.Plugin{}},
				map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: true}})
			apitest.Exec(t, f, `INSERT INTO taste_profiles VALUES (1,'{"likes":{"text":"","refs":[{"kind":"words","id":"`+phrase+`","always":true}]},"dislikes":{"text":"","refs":[]},"areas":["dream"]}')`)
			settled(t, f, ask(t, f))
			got := slices.Sorted(slices.Values(promptsOf(jobsOf(t, f))))
			want := slices.Sorted(slices.Values(test.want))
			for i, prompt := range want {
				want[i] = strings.Replace(prompt, ".,", ",", 1)
			}
			if !slices.Equal(got, want) {
				t.Errorf("queued %q, want %q", got, want)
			}
			// Each job keeps it, for what writes its prompt again as it runs or is retried.
			var kept string
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				return tx.QueryRow("SELECT group_concat(DISTINCT set_aside) FROM jobs").Scan(&kept)
			}); err != nil || strings.Contains(kept, phrase) != (test.aside != nil) || strings.Contains(kept, "nothing of theirs") {
				t.Errorf("the jobs set aside %s: %v", kept, err)
			}
		})
	}
}

// With Enhance on, a word Taste always includes is asked of the rewriter and queues, unless the request goes
// against it, when neither its rewriter nor its prompts have it.
func TestEnhanceLeavesOutWhatItsRequestGoesAgainst(t *testing.T) {
	t.Parallel()
	const phrase = "eye-level camera"
	for name, test := range map[string]struct {
		aside []string
		want  string
	}{
		"set aside": {[]string{phrase}, "Better light."},
		"kept":      {nil, "Better light, " + phrase},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{}
			var told string
			s.enhance = func(system string, prompts []string) []map[string]string {
				s.mu.Lock()
				defer s.mu.Unlock()
				told = system
				return slices.Repeat([]map[string]string{{"text": "Better light."}}, len(prompts))
			}
			s.reply = func(round int, _ []said, st *stream) {
				if round > 0 {
					st.text("Queued.")
					return
				}
				st.call("one", generateArgs(map[string]any{"set_aside": test.aside, "prompts": pictures[:1], "enhance": "improve:enhance"}))
				st.end()
			}
			f := apitest.PluginStudioIn(t, t.TempDir(), s.serve(t), map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}, "taste": taste.Plugin{}},
				map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: true}})
			apitest.Exec(t, f, `INSERT INTO taste_profiles VALUES (1,'{"likes":{"text":"","refs":[{"kind":"words","id":"`+phrase+`","always":true}]},"dislikes":{"text":"","refs":[]},"areas":["dream"]}')`)
			settled(t, f, ask(t, f))
			s.mu.Lock()
			defer s.mu.Unlock()
			if got := strings.Contains(told, phrase); told == "" || got != (test.aside == nil) {
				t.Errorf("the rewriter told of %q: %v, in %q", phrase, got, told)
			}
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, []string{test.want}) {
				t.Errorf("queued %q, want %q", got, test.want)
			}
		})
	}
}
