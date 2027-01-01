package chat_test

import (
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

// Prompts that should have been written again and couldn't be queue as they were, and each says so in its Prompt
// History, where the rest say nothing.
func TestABatchSaysWhichPromptsCouldNotBeRewritten(t *testing.T) {
	t.Parallel()
	const stock = "Soft natural window light on worn oak boards."
	batch := make([]string, len(pictures))
	for i, prompt := range pictures {
		batch[i] = prompt + " " + stock
	}
	for name, c := range map[string]struct {
		prompts []string
		why     string
		skipped int
	}{
		"stock wording":     {batch, "Not reworded, though", len(pictures) - 2},
		"one that leans":    {append([]string{"The same woman as before, now on a ferry."}, pictures[:2]...), "Not written out in full, though", 1},
		"nothing to reword": {pictures, "", 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
				// Cut off before it says anything, which no second try mends.
				reword: func(string, <-chan struct{}) string { panic(http.ErrAbortHandler) },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(map[string]any{"prompts": c.prompts}))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			settled(t, f, ask(t, f))
			made, skipped := jobsOf(t, f), 0
			for _, job := range made {
				if !slices.Contains(c.prompts, job.Prompt) {
					t.Errorf("queued %q", job.Prompt)
				}
				if strings.Contains(job.History, `"skipped"`) {
					skipped++
					if !strings.Contains(job.History, c.why) {
						t.Errorf("Prompt History says %s", job.History)
					}
				}
			}
			if len(made) != len(c.prompts) || skipped != c.skipped {
				t.Errorf("queued %d, of which %d say a step was skipped, want %d and %d", len(made), skipped, len(c.prompts), c.skipped)
			}
		})
	}
}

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
