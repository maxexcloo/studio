package library

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

func TestLegacyModelProfilesAreRemoved(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	before := fstest.MapFS{}
	names, _ := fs.Glob(migrations(), "*.sql")
	for _, name := range names {
		if name < "011" {
			body, _ := fs.ReadFile(migrations(), name)
			before[name] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "library", before); err != nil {
		t.Fatal(err)
	}
	// A legacy profile, a Radiance model imported from a profile and one Radiance doesn't list now.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES
			(0,'models','custom:image-fibo2-comfyui','Fibo 2.0 · ComfyUI','','{"kind":"image","legacyProfile":"image-fibo2-comfyui"}',1,1),
			(0,'models','ltx-2.5-iq8r','LTX-2.5','','{"kind":"video","legacyProfile":"video-ltx-2.5-quality"}',0,1),
			(0,'models','krea-2-turbo-iq8r','Krea 2 Turbo','','{"kind":"image"}',0,1)`)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO model_capabilities(model,fallback_kind) VALUES
			('custom:image-fibo2-comfyui','image'),('ltx-2.5-iq8r','video')`)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO restricted_models VALUES ('custom:image-fibo2-comfyui')`)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO account_groups(id,name,models) VALUES
			('legacy','Legacy','["custom:image-fibo2-comfyui","krea-2-turbo-iq8r"]')`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var records, versions, capabilities, restricted int
	var groupModels string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT
			(SELECT count(*) FROM library_items WHERE kind='models'),
			(SELECT count(*) FROM library_item_versions WHERE id LIKE 'custom:%'),
			(SELECT count(*) FROM model_capabilities),
			(SELECT count(*) FROM restricted_models),
			(SELECT models FROM account_groups WHERE id='legacy')`).
			Scan(&records, &versions, &capabilities, &restricted, &groupModels)
	}); err != nil {
		t.Fatal(err)
	}
	if records != 2 || versions != 0 || capabilities != 1 || restricted != 0 || groupModels != `["krea-2-turbo-iq8r"]` {
		t.Fatalf("after removal: %d records, %d legacy versions, %d capabilities, %d restricted, group models %s",
			records, versions, capabilities, restricted, groupModels)
	}
}
