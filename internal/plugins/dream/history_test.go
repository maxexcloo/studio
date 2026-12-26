package dream

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

// A project's history opens with its making and keeps a change that was undone.
func TestHistoryKeepsCreationAndUndoneChanges(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	s := &service{Store: db, Taste: tasted(db, nil)}
	var p project
	err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		input := projectInput{Name: "Reef", Enabled: true, Brief: brief{Description: "a moonlit reef"}}
		if p, err = writeProject(ctx, tx, a.ID, 0, input, change{by: "dream", why: "From your likes"}); err != nil {
			return err
		}
		input.Name, input.Version = "Lagoon", p.Version
		if _, err = writeProject(ctx, tx, a.ID, p.ID, input, change{by: "you"}); err != nil {
			return err
		}
		p, err = revertProject(ctx, tx, a.ID, p.ID)
		return err
	})
	if err != nil || p.Name != "Reef" {
		t.Fatalf("undo should restore the name: %+v, %v", p, err)
	}
	r := httptest.NewRequestWithContext(ctx, "GET", "/projects/1/changes", nil)
	r.SetPathValue("id", strconv.FormatInt(p.ID, 10))
	w := httptest.NewRecorder()
	plugin.Handle(s.projectChanges).Serve(w, r, a)
	var out struct{ Changes []projectChange }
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
