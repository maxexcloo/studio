package projects

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// A project's history opens with its making and keeps a change that was undone.
func TestHistoryKeepsCreationAndUndoneChanges(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	var p wire.Project
	err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		input := wire.ProjectInput{Name: "Reef", Enabled: true, Brief: wire.Brief{Description: "a moonlit reef"}}
		if p, err = WriteProject(ctx, tx, a.ID, 0, input, Change{By: "dream", Why: "From your likes"}); err != nil {
			return err
		}
		input.Name, input.Version = "Lagoon", p.Version
		if _, err = WriteProject(ctx, tx, a.ID, p.ID, input, Change{By: "you"}); err != nil {
			return err
		}
		p, err = RevertProject(ctx, tx, a.ID, p.ID)
		return err
	})
	if err != nil || p.Name != "Reef" {
		t.Fatalf("undo should restore the name: %+v, %v", p, err)
	}
	r := httptest.NewRequestWithContext(ctx, "GET", "/projects/1/changes", nil)
	r.SetPathValue("id", strconv.FormatInt(p.ID, 10))
	w := httptest.NewRecorder()
	plugin.Handle(s.ProjectChanges).Serve(w, r, a)
	var out struct{ Changes []wire.ProjectChange }
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || len(out.Changes) != 2 {
		t.Fatalf("changes: %d %s, %v", w.Code, w.Body, err)
	}
	undone, created := out.Changes[0], out.Changes[1]
	if !undone.Undone || undone.Undoable || len(undone.Fields) != 1 || undone.Fields[0] != "name" || undone.Before.Name != "Reef" {
		t.Errorf("the undone rename should stay, marked undone: %+v", undone)
	}
	if !created.Created || created.By != "dream" || created.Why != "From your likes" || created.Undoable {
		t.Errorf("the history should open with who made the project and why: %+v", created)
	}
}
