package projects

import (
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// A project limited to another kind's models takes no turn of this one.
func TestProjectTurnsKeepToKindsTheirModelsMake(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	add := func(name, options string) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,local_taste,favoured,enabled)
				VALUES (?,?,'a reef','','',?,0,0,1)`, a.ID, name, options)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	turn := func(models ...string) (p wire.Project) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			p, err = EnabledProject(ctx, tx, a.ID, models)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return p
	}
	add("Clips", `{"constraints":{"models":["clips"]}}`)
	if p := turn("pictures"); p.ID != 0 {
		t.Errorf("an image turn went to %s, which allows only a video model", p.Name)
	}
	if p := turn("clips"); p.Name != "Clips" {
		t.Errorf("a video turn went to %q, want Clips", p.Name)
	}
	add("Any", `{}`)
	if p := turn("pictures"); p.Name != "Any" {
		t.Errorf("an image turn went to %q, want Any", p.Name)
	}
}
