package chat_test

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Where one person runs through a call's pictures, the first is made alone and the rest take it as their
// reference; on a model that takes none they go by words, which the chat's model hears.
func TestOnePersonFollowsTheFirstPicture(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		models []string
		held   bool
		told   string
	}{
		"a model that takes pictures":       {[]string{radiancefake.ImageModel}, true, "others' reference, which holds"},
		"none named":                        {nil, true, "others' reference, which holds"},
		"a model that takes none":           {[]string{radiancefake.ColdModel}, false, "takes no reference picture"},
		"several models, which go by words": {[]string{radiancefake.ImageModel, radiancefake.InpaintModel}, false, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			heard := make(chan string, 1)
			call := map[string]any{"prompts": pictures[:3], "same_person": true}
			if test.models != nil {
				call["models"] = test.models
			}
			s := &script{reply: func(round int, messages []said, st *stream) {
				if round > 0 {
					tell(st, heard, lastResult(messages))
					st.text("Queued.")
					return
				}
				st.call("one", generateArgs(call))
				st.end()
			}}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			settled(t, f, ask(t, f))
			if got := hears(t, heard); test.told == "" && strings.Contains(got, "samePerson") || !strings.Contains(got, test.told) {
				t.Errorf("the chat's model heard %s", got)
			}
			var made []jobs.Job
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
					made = append(made, jobs.Job{ID: id})
				}
				return rows.Err()
			}); err != nil {
				t.Fatal(err)
			}
			if want := 3 * max(1, len(test.models)); len(made) != want {
				t.Fatalf("queued %d jobs, want %d", len(made), want)
			}
			for i := range made {
				job, err := f.DB.Jobs.Job(t.Context(), 1, made[i].ID)
				if err != nil {
					t.Fatal(err)
				}
				made[i] = job
			}
			for i, job := range made {
				references := apitest.ReferencesOf(t, f, job.ID)
				follows := len(references) == 1 && len(made[0].ResultIDs) == 1 && references[0].ID == made[0].ResultIDs[0]
				if follows != (test.held && i > 0) || !follows && len(references) > 0 || strings.Contains(job.Prompt, "reference image") != follows {
					t.Errorf("picture %d ran %q from %+v", i+1, job.Prompt, references)
				}
			}
		})
	}
}
