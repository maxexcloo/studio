package storyboard_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// drawn waits for every still asked for to be made or to fail.
func drawn(t *testing.T, f apitest.Fixture, path string) board {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		b := send(t, f, "GET", path, "", 200)
		open := false
		for _, s := range b.Shots {
			open = open || s.Job != nil && s.Job.Status != "failed" && s.Job.Status != "cancelled"
		}
		if !open {
			return b
		}
	}
	t.Fatal("the stills were never made")
	return board{}
}

// Each shot gets a still of its characters, and redoing or editing one shot takes back only its own
// approval.
func TestStillsAreMadeApprovedAndRedoneOneAtATime(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	f := studio(t, dir)
	face := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image"}})[0]
	mara, err := f.DB.Characters.SaveCharacter(t.Context(), 1, characters.Character{Name: "Mara", Appearance: "a tall woman with silver hair", Face: face})
	if err != nil {
		t.Fatal(err)
	}
	made := send(t, f, "POST", boards, fmt.Sprintf(`{"title":"Pier","shots":[{"prompt":"A pier","characters":[%d]},{"prompt":"A gull","camera":"close-up"},{"prompt":"A boat"}]}`, mara.ID), 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	queued := send(t, f, "POST", path+"/stills", `{}`, 200)
	for i, s := range queued.Shots {
		if s.Job == nil || s.Approved || s.Still != nil {
			t.Fatalf("shot %d wasn't queued: %+v", i, s)
		}
	}
	if refs := apitest.ReferencesOf(t, f, queued.Shots[0].Job.ID); len(refs) != 1 || refs[0].ID != face {
		t.Fatalf("the character's picture wasn't sent: %+v", refs)
	}
	first := drawn(t, f, path)
	var stills []int64
	for i, s := range first.Shots {
		if s.Still == nil || s.Approved || s.Stale {
			t.Fatalf("shot %d has no still to approve: %+v", i, s)
		}
		stills = append(stills, s.Still.ID)
	}
	for i, want := range []int{1, 0, 0} {
		if still, err := f.DB.Items.Media(t.Context(), 1, stills[i]); err != nil || len(still.Characters) != want {
			t.Fatalf("still %d shows %v: %v", i, still.Characters, err)
		}
	}
	apitest.Request(t, f, "POST", path+"/stills", `{}`, nil, 409).Body.Close()
	item, err := f.DB.Items.Media(t.Context(), 1, stills[1])
	if err != nil || item.Origin != "composer" || item.OriginRef != fmt.Sprintf("storyboard:%d", made.ID) {
		t.Fatalf("the still doesn't lead back: %+v, %v", item, err)
	}
	approval := fmt.Sprintf(`{"stills":[%d,%d,%d]}`, stills[0], stills[1], stills[2])
	for i, s := range send(t, f, "PUT", path+"/approval", approval, 200).Shots {
		if !s.Approved {
			t.Fatalf("shot %d isn't approved", i)
		}
		// Approving a still is no Like: only a person's own rating, a winner or animating it is.
		if still, err := f.DB.Items.Media(t.Context(), 1, stills[i]); err != nil || still.Verdict != "neutral" {
			t.Fatalf("approving shot %d's still rated it %q: %v", i, still.Verdict, err)
		}
	}

	// A new length leaves the picture as it was; new words don't.
	shot := func(at int) string { return fmt.Sprintf("%s/shots/%d", path, made.Shots[at].ID) }
	if b := send(t, f, "PATCH", shot(0), fmt.Sprintf(`{"prompt":"A pier","seconds":9,"characters":[%d]}`, mara.ID), 200); !b.Shots[0].Approved {
		t.Fatalf("a length took back the approval: %+v", b.Shots[0])
	}
	b := send(t, f, "PATCH", shot(1), `{"prompt":"Two gulls"}`, 200)
	if b.Shots[1].Approved || !b.Shots[1].Stale || !b.Shots[0].Approved || !b.Shots[2].Approved {
		t.Fatalf("after an edit: %+v", b.Shots)
	}
	send(t, f, "POST", path+"/stills", fmt.Sprintf(`{"shots":[%d]}`, made.Shots[2].ID), 200)
	b = drawn(t, f, path)
	if redone := b.Shots[2]; redone.Still.ID == stills[2] || redone.Approved || !b.Shots[0].Approved || b.Shots[0].Still.ID != stills[0] || b.Shots[1].Still.ID != stills[1] {
		t.Fatalf("after a redo: %+v", b.Shots)
	}
	// The picture it replaced can no longer be approved.
	apitest.Request(t, f, "PUT", path+"/approval", fmt.Sprintf(`{"stills":[%d]}`, stills[2]), nil, 409).Body.Close()

	again := studio(t, dir)
	kept := send(t, again, "GET", path, "", 200)
	if !kept.Shots[0].Approved || !kept.Shots[1].Stale || kept.Shots[2].Still.ID != b.Shots[2].Still.ID {
		t.Fatalf("after a restart: %+v", kept.Shots)
	}
	for i, s := range send(t, again, "PATCH", path, `{"aspect":"9:16"}`, 200).Shots {
		if s.Approved || !s.Stale {
			t.Fatalf("shot %d kept a still of the old shape: %+v", i, s)
		}
	}
	apitest.Request(t, again, "PATCH", path, `{"aspect":"5:1"}`, nil, 400).Body.Close()
}

// A redo that fails leaves the still there was, which can be approved after all.
func TestAFailedRedoKeepsTheStill(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir())
	made := send(t, f, "POST", boards, `{"title":"Pier","shots":[{"prompt":"A pier"}]}`, 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	send(t, f, "POST", path+"/stills", `{}`, 200)
	still := drawn(t, f, path).Shots[0].Still.ID
	send(t, f, "PATCH", fmt.Sprintf("%s/shots/%d", path, made.Shots[0].ID), `{"prompt":"fixture:fail"}`, 200)
	send(t, f, "POST", path+"/stills", `{}`, 200)
	s := drawn(t, f, path).Shots[0]
	if s.Job == nil || s.Job.Status != "failed" || s.Still == nil || s.Still.ID != still || !s.Stale {
		t.Fatalf("after a failure: %+v", s)
	}
	if s = send(t, f, "PUT", path+"/approval", fmt.Sprintf(`{"stills":[%d]}`, still), 200).Shots[0]; !s.Approved || s.Job != nil {
		t.Fatalf("approved after all: %+v", s)
	}
	if s = send(t, f, "PUT", path+"/approval", fmt.Sprintf(`{"stills":[%d],"withdraw":true}`, still), 200).Shots[0]; s.Approved || s.Still.ID != still {
		t.Fatalf("withdrawn: %+v", s)
	}
}

// A still's Prompt History tells how its words came about: chosen as an idea, written, edited, then given a character.
func TestAStillKeepsHowItsPromptCameAbout(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir())
	mara, err := f.DB.Characters.SaveCharacter(t.Context(), 1, characters.Character{Name: "Mara", Appearance: "a tall woman with silver hair"})
	if err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("%s/%d", boards, send(t, f, "POST", boards, `{"title":"Pier","brief":"A ferry leaves at dawn"}`, 201).ID)
	written := send(t, f, "POST", path+"/write", `{"count":2}`, 200)
	send(t, f, "PATCH", fmt.Sprintf("%s/shots/%d", path, written.Shots[0].ID), fmt.Sprintf(`{"prompt":"Mara waves from the pier","characters":[%d]}`, mara.ID), 200)
	send(t, f, "POST", path+"/stills", `{}`, 200)
	b := drawn(t, f, path)
	for i, want := range [][]provenance.PromptStepKind{
		{provenance.StepIdea, provenance.StepWritten, provenance.StepEdited, provenance.StepCharacters},
		{provenance.StepIdea, provenance.StepWritten},
	} {
		history, err := f.DB.Items.MediaPromptHistory(t.Context(), 1, b.Shots[i].Still.ID)
		if err != nil {
			t.Fatal(err)
		}
		var got []provenance.PromptStepKind
		for _, step := range history {
			if step.Step != provenance.StepSent {
				got = append(got, step.Step)
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("shot %d's prompt history is %v, not %v", i, got, want)
		}
	}
}
