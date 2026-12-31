package proposals

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// Accepting a merge folds one project into the other and Undo brings both back; a restore
// unarchives its project and Undo archives it again.
func TestMergeAndRestoreSuggestionsUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, _ := dreamtest.FakeChat(t, "resident", `{}`)
	s := New(&core.Service{Services: services})
	s.Publish = func(int64, string, any) error { return nil }
	s.Scheduler = core.NewScheduler()
	var keep, fold, gone wire.Project
	var merge, restore wire.Proposal
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		write := func(name string) (wire.Project, error) {
			return projects.WriteProject(ctx, tx, a.ID, 0, wire.ProjectInput{Name: name, Enabled: true, Brief: wire.Brief{Description: "a " + name}}, projects.Change{By: "you"})
		}
		if keep, err = write("harbour at night"); err != nil {
			return err
		}
		if fold, err = write("night harbour"); err != nil {
			return err
		}
		if gone, err = write("old lighthouse"); err != nil {
			return err
		}
		if err = projects.ArchiveProject(ctx, tx, a.ID, gone.ID, projects.Change{By: "you"}); err != nil {
			return err
		}
		if gone, err = projects.GetProject(ctx, tx, a.ID, gone.ID); err != nil {
			return err
		}
		draft := keep.Input()
		draft.Version, draft.Brief.Description = keep.Version, "harbours after dark"
		if merge, _, err = addProposal(ctx, tx, a.ID, wire.Proposal{By: "dream", Kind: "merge", Key: "merge", Title: "Merge", ProjectID: &keep.ID, MergeID: &fold.ID, Draft: draft}); err != nil {
			return err
		}
		restoring := gone.Input()
		restoring.Version = gone.Version
		restore, _, err = addProposal(ctx, tx, a.ID, wire.Proposal{By: "dream", Kind: "restore", Key: "restore", Title: "Bring Back", ProjectID: &gone.ID, Draft: restoring})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	decide := func(id int64, method string) {
		t.Helper()
		r := httptest.NewRequestWithContext(ctx, method, "/", strings.NewReader(`{"action":"accept"}`))
		r.SetPathValue("id", fmt.Sprint(id))
		w := httptest.NewRecorder()
		if method == "PUT" {
			plugin.Handle(s.DecideProposal).Serve(w, r, a)
		} else {
			plugin.Handle(s.UndoProposal).Serve(w, r, a)
		}
		if w.Code != 200 {
			t.Fatalf("%s %d: %d %s", method, id, w.Code, w.Body)
		}
	}
	state := func(id int64) wire.Project {
		t.Helper()
		var p wire.Project
		if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) { p, err = projects.GetProject(ctx, tx, a.ID, id); return err }); err != nil {
			t.Fatal(err)
		}
		return p
	}
	decide(merge.ID, "PUT")
	if state(keep.ID).Brief.Description != "harbours after dark" || !state(fold.ID).Archived {
		t.Fatal("accepting a merge should write the joined brief and archive the other project")
	}
	decide(merge.ID, "DELETE")
	if state(keep.ID).Brief.Description != keep.Brief.Description || state(fold.ID).Archived {
		t.Fatal("undoing a merge should bring both projects back")
	}
	decide(restore.ID, "PUT")
	if state(gone.ID).Archived {
		t.Fatal("accepting a restore should bring the project back")
	}
	decide(restore.ID, "DELETE")
	if !state(gone.ID).Archived {
		t.Fatal("undoing a restore should archive the project again")
	}
}

// Things saved in Civitai and Reddit suggest a project, unless Dream's settings turn it off.
func TestSavedBrowsingSuggestsAProject(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, _ := dreamtest.FakeChat(t, "resident",
		`{"name":"Alpine Huts","description":"remote mountain huts in every season","styles":"film photography","scope":"Fixed: mountain huts; open: season, weather, people","examples":["a hut under deep snow","hikers resting by a hut in summer","a hut lit at dusk","fog around a ridge hut","a hut kitchen at breakfast"],"why":"From huts you saved"}`)
	s := New(&core.Service{Services: services})
	s.Enabled = func(name string) bool { return name == "taste" || name == "civitai" }
	saved := make([]taste.Browsed, browsedLeast)
	for i := range saved {
		saved[i] = taste.Browsed{Site: "civitai", Phrases: []string{"mountain hut", "snow"}}
	}
	s.Core = domains.New(domains.Offers{Taste: browsing{dreamtest.Tasted(s.Store, nil).Taste(), saved}})
	got, err := s.fromBrowsing(ctx, a, nil, nil)
	if err != nil || len(got) != 1 || got[0].Title != "Alpine Huts" || len(got[0].Examples) != 5 || got[0].Key != "browse:alpine huts" {
		t.Fatalf("suggested = %+v, %v", got, err)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,settings) VALUES (?,'{"learnCivitai":false,"learnReddit":false}')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.fromBrowsing(ctx, a, nil, nil); err != nil || len(got) != 0 {
		t.Fatalf("browsing off still suggested %+v, %v", got, err)
	}
}

// browsing is Taste where the account saved items on other sites.
type browsing struct {
	domains.Taste
	saved []taste.Browsed
}

func (b browsing) Browsed(context.Context, *sql.Tx, int64, []string, int) ([]taste.Browsed, error) {
	return b.saved, nil
}

// A brief Dream suggests names nothing the account never wants, but for what the project's own brief says.
func TestASuggestedBriefKeepsToNever(t *testing.T) {
	t.Parallel()
	const hatted, plain = "sailors in wide hats", "sailors at dusk"
	for from, want := range map[string]string{"sailors": plain, "sailors and their hats": hatted} {
		services, a, sent := dreamtest.FakeChat(t, "resident", `{"field":"description","text":"`+hatted+`"}`, `{"field":"description","text":"`+plain+`"}`)
		dreamtest.NeverHats(t, services.Store, a.ID)
		base := &core.Service{Services: services}
		s := New(base)
		by, err := s.briefs(t.Context(), a, wire.Project{Brief: wire.Brief{Description: from}})
		if err != nil {
			t.Fatal(err)
		}
		reply, err := by.Edit(t.Context(), []string{"Brief: " + from}, []string{"No sailors."}, false, nil)
		if err != nil || reply.Text != want {
			t.Errorf("a brief of %q became %q: %v", from, reply.Text, err)
		}
		if told := strings.Contains((*sent)[0], taste.NeverLead+"hats"); told != (want == plain) {
			t.Errorf("a brief of %q: told %v", from, told)
		}
	}
}
