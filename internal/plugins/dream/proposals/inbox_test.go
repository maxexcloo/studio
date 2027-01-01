package proposals

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// Dream's suggestions saved before a word was marked Never wait unseen if their brief names it, but for what the
// project they start from says already, and one the person made themselves.
func TestWaitingSuggestionsKeepToNever(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, _ := dreamtest.FakeChat(t, "resident", `{}`)
	s := New(&core.Service{Services: services})
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, name := range []string{"sailors", "sailors and their hats"} {
			project, err := projects.WriteProject(ctx, tx, a.ID, 0, wire.ProjectInput{Name: "On " + name, Enabled: true, Brief: wire.Brief{Description: name}}, projects.Change{By: "you"})
			if err != nil {
				return err
			}
			draft := project.Input()
			draft.Version, draft.Brief.Description = project.Version, name+", in wide hats"
			if _, _, err := addProposal(ctx, tx, a.ID, wire.Proposal{By: "dream", Kind: "brief", Key: name, Title: "Edit " + name, ProjectID: &project.ID, Draft: draft}); err != nil {
				return err
			}
		}
		for by, brief := range map[string]wire.Brief{"dream": {Description: "hats on hooks"}, "you": {Description: "hats on pegs"}} {
			if _, _, err := addProposal(ctx, tx, a.ID, wire.Proposal{By: by, Kind: "project", Key: by, Title: "From " + by, Draft: wire.ProjectInput{Name: "Hooks", Brief: brief}}); err != nil {
				return err
			}
		}
		// One whose project, or whose other project to merge, is deleted goes with it.
		for _, merged := range []bool{false, true} {
			gone, err := projects.WriteProject(ctx, tx, a.ID, 0, wire.ProjectInput{Name: fmt.Sprint("Gone ", merged), Enabled: true, Brief: wire.Brief{Description: "ropes"}}, projects.Change{By: "you"})
			if err != nil {
				return err
			}
			p := wire.Proposal{By: "dream", Kind: "brief", Key: gone.Name, Title: gone.Name, ProjectID: &gone.ID, Draft: gone.Input()}
			if merged {
				p.Kind, p.ProjectID, p.MergeID = "merge", nil, &gone.ID
			}
			if _, _, err := addProposal(ctx, tx, a.ID, p); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM dream_projects WHERE id=?", gone.ID); err != nil {
				return err
			}
		}
		// What to keep out is there to name it.
		_, _, err := addProposal(ctx, tx, a.ID, wire.Proposal{By: "dream", Kind: "project", Key: "avoid", Title: "Avoids", Draft: wire.ProjectInput{Name: "Decks", Brief: wire.Brief{Description: "bare decks", Avoid: "hats"}}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	waiting := func() (titles []string) {
		list, err := s.Inbox(ctx, a, InboxQuery{})
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range list.Proposals {
			titles = append(titles, p.Title)
		}
		slices.Sort(titles)
		return titles
	}
	if got := waiting(); len(got) != 5 {
		t.Errorf("with nothing marked, %q wait", got)
	}
	dreamtest.NeverHats(t, s.Store, a.ID)
	if got, want := waiting(), []string{"Avoids", "Edit sailors and their hats", "From you"}; !slices.Equal(got, want) {
		t.Errorf("%q wait, want %q", got, want)
	}
}
