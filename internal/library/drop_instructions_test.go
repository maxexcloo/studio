package library

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestInstructionRecordsAreDeleted(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	before := fstest.MapFS{}
	names, _ := fs.Glob(migrations(), "*.sql")
	for _, name := range names {
		if name < "010" {
			body, _ := fs.ReadFile(migrations(), name)
			before[name] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "library", before); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES
			(0,'instructions','legacy:instruction:scene','Scene','','{"instruction":"Describe the scene."}',0,1),
			(0,'templates','rewrite','Improve Prompt','','{"instruction":"Rewrite it."}',0,1),
			(0,'guides','qwen','Qwen','','{"instruction":"Write tags."}',0,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var items, versions int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM library_items WHERE kind IN ('instructions','templates','guides')").Scan(&items); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM library_item_versions WHERE kind IN ('instructions','templates','guides')").Scan(&versions)
	}); err != nil {
		t.Fatal(err)
	}
	if items != 1 || versions != 1 {
		t.Fatalf("%d records and %d versions remain, want only the guide", items, versions)
	}
}
