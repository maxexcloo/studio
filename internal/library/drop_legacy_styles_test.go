package library

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestUneditedLegacyStyleCopiesAreDeleted(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	copied, edited := systemStyles[0], systemStyles[1]
	data := func(s Style, instruction string) string {
		b, _ := json.Marshal(map[string]string{"kind": s.Kind, "instruction": instruction})
		return string(b)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES
			(0,'styles',?,?,'',?,0,1), (0,'styles',?,?,'',?,0,1)`,
			"legacy:"+copied.ID, copied.Name, data(copied, copied.Instruction),
			"legacy:"+edited.ID, edited.Name, data(edited, "My own wording."))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var left string
	var versions int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT group_concat(id) FROM library_items WHERE kind='styles' AND id LIKE 'legacy:%'").Scan(&left); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM library_item_versions WHERE kind='styles' AND id LIKE 'legacy:%'").Scan(&versions)
	}); err != nil {
		t.Fatal(err)
	}
	if left != "legacy:"+edited.ID || versions != 1 {
		t.Fatalf("legacy styles %q with %d versions remain, want only the edited copy", left, versions)
	}
	// The kept copy takes its built-in's place rather than listing beside it.
	styles, err := Styles(ctx, db, store.Account{}, edited.Kind)
	if err != nil {
		t.Fatal(err)
	}
	named := 0
	for _, s := range styles {
		if s.Name == edited.Name {
			named++
		}
	}
	if named != 1 {
		t.Fatalf("%s listed %d times", edited.Name, named)
	}
}
