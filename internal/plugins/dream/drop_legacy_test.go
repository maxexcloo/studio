package dream

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// before is a migration set without its files from first on.
func before(t *testing.T, source fs.FS, first string) fstest.MapFS {
	t.Helper()
	out := fstest.MapFS{}
	names, _ := fs.Glob(source, "*.sql")
	for _, name := range names {
		if name < first {
			body, _ := fs.ReadFile(source, name)
			out[name] = &fstest.MapFile{Data: body}
		}
	}
	return out
}

func TestOnlyImportedTasteAndDreamHistoryIsDropped(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	dreams, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", before(t, tastes.Migrations, "008")); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", before(t, dreams, "009")); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	// An imported gallery item keeps its like; a Studio one keeps its like and Dream card.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, statement := range []string{
			`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,legacy_key,verdict)
				VALUES (?1,'image','old.png',1,1,0,'image/png','old','fixture','{}','',0,'old','star'),
				(?1,'image','new.png',1,1,0,'image/png','new','fixture','{}','',0,NULL,'star')`,
			`INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at) VALUES (?1,'single','image','decided','new','',0)`,
			`INSERT INTO legacy_import_records VALUES ('taste:x',?1,'taste','{"signals":[]}'),
				('dream:x',?1,'dream','{"recent":["old"]}'),('gallery:old',?1,'dream-item','{"state":"kept"}'),
				('chat:x',?1,'chat','{}')`,
		} {
			if _, err := tx.ExecContext(ctx, statement, a.ID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", dreams); err != nil {
		t.Fatal(err)
	}
	var kinds string
	var liked, cards, history, dirty int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT (SELECT group_concat(kind) FROM legacy_import_records),
			(SELECT count(*) FROM media WHERE verdict='star'), (SELECT count(*) FROM dream_cards),
			(SELECT count(*) FROM sqlite_schema WHERE name='dream_legacy_history'),
			(SELECT count(*) FROM taste_dirty WHERE media_id=0)`).Scan(&kinds, &liked, &cards, &history, &dirty)
	}); err != nil {
		t.Fatal(err)
	}
	if kinds != "chat" || liked != 2 || cards != 1 || history != 0 || dirty != 0 {
		t.Fatalf("imported records left %q (want only chat), liked %d, cards %d, history view %d, history work %d",
			kinds, liked, cards, history, dirty)
	}
}
