package dream

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
)

// Accepting a merge folds one project into the other and Undo brings both back; a restore
// unarchives its project and Undo archives it again.
func TestMergeAndRestoreSuggestionsUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a, _ := fakeChat(t, "resident", `{}`)
	s.Publish = func(int64, string, any) error { return nil }
	s.scheduler = newScheduler()
	var keep, fold, gone project
	var merge, restore proposal
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		write := func(name string) (project, error) {
			return writeProject(ctx, tx, a.ID, 0, projectInput{Name: name, Enabled: true, Brief: brief{Description: "a " + name}}, change{by: "you"})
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
		if err = archiveProject(ctx, tx, a.ID, gone.ID, change{by: "you"}); err != nil {
			return err
		}
		if gone, err = getProject(ctx, tx, a.ID, gone.ID); err != nil {
			return err
		}
		draft := keep.input()
		draft.Version, draft.Brief.Description = keep.Version, "harbours after dark"
		if merge, _, err = addProposal(ctx, tx, a.ID, proposal{by: "dream", Kind: "merge", key: "merge", Title: "Merge", ProjectID: &keep.ID, MergeID: &fold.ID, Draft: draft}); err != nil {
			return err
		}
		restoring := gone.input()
		restoring.Version = gone.Version
		restore, _, err = addProposal(ctx, tx, a.ID, proposal{by: "dream", Kind: "restore", key: "restore", Title: "Bring Back", ProjectID: &gone.ID, Draft: restoring})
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
			plugin.Handle(s.decideProposal).Serve(w, r, a)
		} else {
			plugin.Handle(s.undoProposal).Serve(w, r, a)
		}
		if w.Code != 200 {
			t.Fatalf("%s %d: %d %s", method, id, w.Code, w.Body)
		}
	}
	state := func(id int64) project {
		t.Helper()
		var p project
		if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) { p, err = getProject(ctx, tx, a.ID, id); return err }); err != nil {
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
	s, a, _ := fakeChat(t, "resident",
		`{"name":"Alpine Huts","description":"remote mountain huts in every season","styles":"film photography","scope":"Fixed: mountain huts; open: season, weather, people","examples":["a hut under deep snow","hikers resting by a hut in summer","a hut lit at dusk","fog around a ridge hut","a hut kitchen at breakfast"],"why":"From huts you saved"}`)
	s.Enabled = func(name string) bool { return name == "taste" || name == "civitai" }
	saved := make([]taste.Browsed, browsedLeast)
	for i := range saved {
		saved[i] = taste.Browsed{Site: "civitai", Phrases: []string{"mountain hut", "snow"}}
	}
	s.Core = domains.New(domains.Offers{Taste: browsing{tasted(s.Store, nil).Taste(), saved}})
	got, err := s.fromBrowsing(ctx, a, nil, nil)
	if err != nil || len(got) != 1 || got[0].Title != "Alpine Huts" || len(got[0].Examples) != 5 || got[0].key != "browse:alpine huts" {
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
