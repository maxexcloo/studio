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
			var history string
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				return tx.QueryRow("SELECT prompt_history FROM jobs ORDER BY id DESC").Scan(&history)
			}); err != nil || strings.Contains(history, `"`+string(provenance.StepTaste)+`"`) != (test.aside == nil) {
				t.Errorf("Prompt History says %s: %v", history, err)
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
