package chat_test

import (
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

// A batch whose prompts all say the same stock line keeps it in the first two, and the rest are written again,
// in one more try where the writer gives them all the same new one. A batch of saved people is left as it is.
func TestABatchOfStockWordingComesOutChanged(t *testing.T) {
	t.Parallel()
	const stock, again = ", soft natural window light on worn oak boards.", ", a slow golden haze over quiet harbour stones."
	batch := make([]string, len(pictures))
	for i, prompt := range pictures {
		batch[i] = strings.TrimSuffix(prompt, ".") + stock
	}
	for name, characters := range map[string][]string{"open": nil, "saved people": {"Mara"}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var written atomic.Int32
			s := &script{
				reword: func(given string, _ <-chan struct{}) string {
					n := written.Add(1)
					at := slices.IndexFunc(pictures, func(p string) bool { return strings.Contains(given, strings.TrimSuffix(p, ".")) })
					if strings.Contains(given, stock[2:20]) {
						return strings.TrimSuffix(pictures[at], ".") + again
					}
					return strings.TrimSuffix(pictures[at], ".") + fmt.Sprintf(", take%d.", n)
				},
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					call := map[string]any{"prompts": batch}
					if characters != nil {
						call["characters"] = characters
					}
					st.call("one", generateArgs(call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			apitest.Exec(t, f, `INSERT INTO characters(account_id,name,appearance) VALUES (1,'Mara','A tall woman of forty')`)
			settled(t, f, ask(t, f))
			kept, renewed := 0, 0
			got := promptsOf(jobsOf(t, f))
			for _, prompt := range got {
				if strings.Contains(prompt, stock) {
					kept++
				}
				if strings.Contains(prompt, again) {
					renewed++
				}
			}
			switch {
			case len(got) != len(pictures):
				t.Fatalf("queued %q", got)
			case characters != nil && (kept != len(pictures) || written.Load() != 0):
				t.Errorf("a batch of saved people was written again: %q", got)
			case characters == nil && (kept != 2 || renewed != 2):
				t.Errorf("%d prompts keep the stock line and %d the new one, want 2 of each: %q", kept, renewed, got)
			}
		})
	}
}
