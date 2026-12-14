package library

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

func TestLegacyStyleCopiesAreDeleted(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	before := fstest.MapFS{}
	names, _ := fs.Glob(migrations(), "*.sql")
	for _, name := range names {
		if name < "018" {
			body, _ := fs.ReadFile(migrations(), name)
			before[name] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "library", before); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES
			(0,'styles','legacy:improve:candid','Candid','','{"kind":"improve","instruction":"Candid."}',0,1),
			(0,'styles','legacy:change:undress','Undress','','{"kind":"change","instruction":"Undress."}',1,1)`)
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
		if err := tx.QueryRowContext(ctx, "SELECT group_concat(id) FROM library_items WHERE kind='styles'").Scan(&left); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM library_item_versions WHERE kind='styles'").Scan(&versions)
	}); err != nil {
		t.Fatal(err)
	}
	if left != "legacy:change:undress" || versions != 1 {
		t.Fatalf("styles %q with %d versions remain, want only the legacy style without a built-in", left, versions)
	}
}
