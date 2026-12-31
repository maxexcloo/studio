package chat_test

import (
	"database/sql"
	"fmt"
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
			made := finished(t, f)
			if want := 3 * max(1, len(test.models)); len(made) != want {
				t.Fatalf("queued %d jobs, want %d", len(made), want)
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

// finished are all the jobs, in order, each with its results.
func finished(t *testing.T, f apitest.Fixture) (out []jobs.Job) {
	t.Helper()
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
	}); err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		job, err := f.DB.Jobs.Job(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, job)
	}
	return out
}

// A request too long for one call goes on in another by its title, whose pictures all follow the first call's
// first, so both show one person.
func TestAFurtherCallFollowsTheSamePerson(t *testing.T) {
	t.Parallel()
	s := &script{reply: func(round int, _ []said, st *stream) {
		if round > 1 {
			st.text("Queued.")
			return
		}
		st.call([]string{"one", "two"}[round], generateArgs(map[string]any{"title": "A Year in the Garden", "models": []string{radiancefake.ImageModel}, "same_person": true,
			"prompts": pictures[2*round : 2*round+2]}))
		st.end()
	}}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	settled(t, f, ask(t, f))
	made := finished(t, f)
	if len(made) != 4 || len(made[0].ResultIDs) != 1 {
		t.Fatalf("made %+v", made)
	}
	for i, job := range made[1:] {
		if references := apitest.ReferencesOf(t, f, job.ID); len(references) != 1 || references[0].ID != made[0].ResultIDs[0] {
			t.Errorf("picture %d followed %+v, want %d", i+2, references, made[0].ResultIDs[0])
		}
	}
}

// Cancelling the first picture queues none of those that were to follow it, and the chat's model hears why.
func TestCancellingTheFirstPictureStopsTheRest(t *testing.T) {
	t.Parallel()
	heard := make(chan string, 1)
	s := &script{reply: func(round int, messages []said, st *stream) {
		if round > 0 {
			tell(st, heard, lastResult(messages))
			st.text("Stopped.")
			return
		}
		st.call("one", generateArgs(map[string]any{"prompts": pictures[:3], "models": []string{radiancefake.ImageModel}, "same_person": true}))
		st.end()
	}}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	// Held in the queue, so it is still to be made when it is cancelled.
	apitest.Request(t, f, "PUT", "/api/admin/queue", `{"paused":true}`, nil, 200).Body.Close()
	path := ask(t, f)
	until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
	until(t, "the chat to say it is made first", func() bool {
		return strings.HasPrefix(read(t, f, path).Conversation.Waiting, "Making the first picture")
	})
	apitest.Request(t, f, "POST", fmt.Sprintf("/api/queue/groups/%d/cancel", jobsOf(t, f)[0].Group), "", nil, 200).Body.Close()
	settled(t, f, path)
	if got := hears(t, heard); !strings.Contains(got, "cancelled the first picture") || strings.Contains(got, "samePerson") {
		t.Errorf("the chat's model heard %s", got)
	}
	if made := jobsOf(t, f); len(made) != 1 || made[0].Status != "cancelled" {
		t.Errorf("queued %+v", made)
	}
}
