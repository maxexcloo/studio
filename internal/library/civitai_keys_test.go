package library

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestCivitaiLoraDuplicatesMergeIntoTheFileRecord(t *testing.T) {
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
		if name < "007" {
			body, _ := fs.ReadFile(migrations(), name)
			before[name] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "library", before); err != nil {
		t.Fatal(err)
	}
	snapshot := `{"civitai":{"id":42,"modelVersions":[{"id":38,"files":[{"type":"Model","primary":true,"name":"canon_krea2.safetensors"}]}]},"versionId":38}`
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES
			(0,'loras','canon_krea2','Canon UltraReal','','{}',0,1),
			(0,'loras','civitai:42','Canon','',?,0,1)`, snapshot)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var ids []string
	var name string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id FROM library_items WHERE kind='loras' ORDER BY id")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return tx.QueryRowContext(ctx, "SELECT name FROM library_items WHERE id='canon_krea2'").Scan(&name)
	}); err != nil {
		t.Fatal(err)
	}
	keys, err := CivitaiLoras(ctx, db)
	if err != nil || len(ids) != 1 || ids[0] != "canon_krea2" || name != "Canon UltraReal" ||
		len(keys) != 1 || keys[0] != (CivitaiLora{ID: "canon_krea2", ModelID: 42, VersionID: 38}) {
		t.Fatalf("merged LoRA records: %v %q %+v %v", ids, name, keys, err)
	}
}
