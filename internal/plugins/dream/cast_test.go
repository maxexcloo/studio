package dream

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/characters"
)

func TestProjectKeepsItsCastThroughEditsAndDeletion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	other, err := db.Accounts.SignIn(ctx, "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	s := newService(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	mara := dreamtest.CastCharacter(t, db, a.ID, characters.Character{Name: "Mara", Appearance: "a tall sailor with a grey braid"})
	theirs := dreamtest.CastCharacter(t, db, other.ID, characters.Character{Name: "Tom", Appearance: "a baker with round glasses"})
	in := wire.ProjectInput{Name: "Reef", Enabled: true, Brief: wire.Brief{Description: "a moonlit reef"}, Cast: wire.Cast{Characters: []int64{mara.ID}}}
	p, err := s.projects.CreateProject(ctx, a, in)
	if err != nil || !slices.Equal(p.Cast.Characters, []int64{mara.ID}) {
		t.Fatalf("a project should keep its cast: %+v, %v", p.Cast, err)
	}
	for _, id := range []int64{theirs.ID, 999} {
		refused := p.Input()
		refused.Version, refused.Cast.Characters = p.Version, []int64{mara.ID, id}
		if _, err := s.projects.EditProject(ctx, a, wire.ProjectEdit{Named: wire.Named{ID: p.ID}, ProjectInput: refused}); !errors.Is(err, projects.ErrCharacter) {
			t.Fatalf("character %d isn't the account's: %v", id, err)
		}
	}
	lines := func() (out []string) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) { out, err = projects.CastLines(ctx, tx, a.ID, p.Cast); return err }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	mara.Appearance = "a tall sailor with a red braid"
	dreamtest.CastCharacter(t, db, a.ID, mara)
	if got := lines(); len(got) != 2 || got[1] != "Mara: a tall sailor with a red braid" {
		t.Fatalf("a changed character should read as they are now: %q", got)
	}

	// Deleted, the character is no one, and the project still saves; their ID never names another.
	if err := db.Characters.DeleteCharacter(ctx, a.ID, mara.ID); err != nil {
		t.Fatal(err)
	}
	if next := dreamtest.CastCharacter(t, db, a.ID, characters.Character{Name: "Ines", Appearance: "a potter"}); next.ID == mara.ID {
		t.Fatal("a new character took a deleted one's ID")
	}
	if got := lines(); len(got) != 0 {
		t.Fatalf("a deleted character should be no one: %q", got)
	}
	updated, err := s.projectAction(ctx, a, json.RawMessage(`{"id":1,"version":1,"favoured":true}`), []string{"update"})
	if err != nil {
		t.Fatal(err)
	}
	if p = updated.(wire.Project); !p.Favoured || !slices.Equal(p.Cast.Characters, []int64{mara.ID}) {
		t.Fatalf("a chat's edit should keep the cast it leaves out: %+v", p)
	}
	cleared := p.Input()
	cleared.Version, cleared.Cast = p.Version, wire.Cast{}
	if p, err = s.projects.EditProject(ctx, a, wire.ProjectEdit{Named: wire.Named{ID: p.ID}, ProjectInput: cleared}); err != nil || len(p.Cast.Characters) != 0 {
		t.Fatalf("the cast should clear: %+v, %v", p.Cast, err)
	}
	history, err := s.projects.ProjectChanges(ctx, a, wire.Named{ID: p.ID})
	if err != nil || !slices.Equal(history.Changes[0].Fields, []string{"cast"}) || !slices.Equal(history.Changes[1].Fields, []string{"favoured"}) {
		t.Fatalf("the history should name the cast's change alone: %+v, %v", history, err)
	}
	if p, err = s.projects.UndoProject(ctx, a, wire.Named{ID: p.ID}); err != nil || !slices.Equal(p.Cast.Characters, []int64{mara.ID}) {
		t.Fatalf("undo should bring the cast back: %+v, %v", p.Cast, err)
	}
	if _, err := s.projects.Project(ctx, other, wire.Named{ID: p.ID}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("another account shouldn't read the project: %v", err)
	}
}
