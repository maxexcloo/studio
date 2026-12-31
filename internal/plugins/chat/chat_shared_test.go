package chat_test

import (
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

// A batch whose prompts all say one stock line keeps it in the first two, and the rest are written again without
// their writer seeing how each opens. What the person asks for, or Chat remembers for them, is no stock, nor is
// anything in a batch of saved people.
func TestABatchOfStockWordingComesOutChanged(t *testing.T) {
	t.Parallel()
	const stock, own = "Soft natural window light on worn oak boards.", "Rain ticks on the glass."
	batch := make([]string, len(pictures))
	for i, prompt := range pictures {
		batch[i] = prompt + " " + stock
	}
	for name, c := range map[string]struct {
		characters []string
		memory     string
		reply      string
		written    int
	}{
		"open":                            {nil, "", own, len(pictures) - 2},
		"kept by its writer":              {nil, "", stock, 0},
		"saved people":                    {[]string{"Mara"}, "", own, 0},
		"what Chat was asked to remember": {nil, "Always soft natural window light on worn oak boards", own, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var mu sync.Mutex
			var given []string
			s := &script{
				reword: func(prompt string, _ <-chan struct{}) string {
					mu.Lock()
					defer mu.Unlock()
					given = append(given, prompt)
					return c.reply
				},
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					call := map[string]any{"prompts": batch}
					if c.characters != nil {
						call["characters"] = c.characters
					}
					st.call("one", generateArgs(call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			apitest.Exec(t, f, `INSERT INTO characters(account_id,name,appearance) VALUES (1,'Mara','A tall woman of forty')`)
			if c.memory != "" {
				apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatMemory":"`+c.memory+`"}`, nil, 200).Body.Close()
			}
			settled(t, f, ask(t, f))
			made := jobsOf(t, f)
			if len(made) != len(pictures) {
				t.Fatalf("queued %d", len(made))
			}
			written := 0
			for _, job := range made {
				if !slices.ContainsFunc(pictures, func(p string) bool { return strings.Contains(job.Prompt, p) }) {
					t.Errorf("an opening changed: %q", job.Prompt)
				}
				if !strings.Contains(job.Prompt, own) {
					continue
				}
				written++
				if !strings.Contains(job.History, `The batch shared: soft natural window light`) {
					t.Errorf("Prompt History doesn't say why: %s", job.History)
				}
			}
			if written != c.written {
				t.Errorf("%d prompts were written again, want %d", written, c.written)
			}
			for _, prompt := range given {
				if slices.ContainsFunc(pictures, func(p string) bool { return strings.Contains(prompt, p) }) {
					t.Errorf("the writer was given an opening to change: %q", prompt)
				}
			}
			if asked := len(given) > 0; asked != (name == "open" || name == "kept by its writer") {
				t.Errorf("a writer was asked %d times", len(given))
			}
		})
	}
}
