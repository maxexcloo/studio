package chat_test

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A picture a chat makes names the model that wrote its prompt: the chat's own where the call gave
// it, and the writer's where Studio had each scene written.
func TestAChatsPicturesKeepWhoWroteTheirPrompts(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		call map[string]any
		want []string
	}{
		"prompts of its own": {map[string]any{"prompts": pictures[3:5], "models": []string{radiancefake.ImageModel}}, []string{"chat fixture-chat"}},
		"scenes written":     {map[string]any{"prompt": "People at work", "scenes": 2, "models": []string{radiancefake.ImageModel}}, []string{"chat fixture-chat", "idea fixture-chat", "written fixture-chat"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(test.call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			apitest.Request(t, f, "PATCH", "/api/preferences", `{"enhance":"off","enhanceAddOns":[]}`, nil, 200).Body.Close()
			path := ask(t, f)
			settled(t, f, path)
			got := apitest.ReadJSON[struct{ Messages []struct{ Writers []string } }](t, apitest.Request(t, f, "GET", path, "", nil, 200))
			if len(got.Messages) != 4 || !slices.Equal(got.Messages[2].Writers, []string{"fixture-chat"}) {
				t.Errorf("the call's writers: %+v", got.Messages)
			}
			var ids []int64
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				rows, err := tx.QueryContext(t.Context(), "SELECT id FROM jobs ORDER BY id")
				if err != nil {
					return err
				}
				defer rows.Close()
				for rows.Next() {
					var id int64
					if err := rows.Scan(&id); err != nil {
						return err
					}
					ids = append(ids, id)
				}
				return rows.Err()
			}); err != nil || len(ids) != 2 {
				t.Fatalf("jobs %v: %v", ids, err)
			}
			for _, id := range ids {
				h, err := f.DB.Jobs.JobPromptHistory(t.Context(), 1, id)
				if err != nil {
					t.Fatal(err)
				}
				steps := []string{}
				for _, step := range h.Before() {
					steps = append(steps, fmt.Sprint(step.Step, " ", step.Model))
				}
				if !slices.Equal(steps, test.want) && !slices.Equal(steps, test.want[len(test.want)-1:]) {
					t.Errorf("job %d took %q, want %q", id, steps, test.want)
				}
				if last, _ := h.Words(); !slices.Contains(pictures, last) {
					t.Errorf("job %d ended at %q", id, last)
				}
				if h[0].Step == provenance.StepTyped {
					t.Errorf("job %d says a person typed it", id)
				}
			}
		})
	}
}
