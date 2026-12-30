package database_test

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

func TestMigrationsApplyByName(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Each file fails if it runs twice.
	table := func(name string) *fstest.MapFile {
		return &fstest.MapFile{Data: []byte("CREATE TABLE " + name + " (id INTEGER);")}
	}
	set := fstest.MapFS{"001_a.sql": table("fixture_a"), "003_c.sql": table("fixture_c")}
	if err := db.MigratePlugin(ctx, "fixture", set); err != nil {
		t.Fatal(err)
	}
	set["004_d.sql"] = table("fixture_d")
	if err := db.MigratePlugin(ctx, "fixture", set); err != nil {
		t.Fatalf("a later migration was not applied alone: %v", err)
	}
	set["002_b.sql"] = table("fixture_b")
	if err := db.MigratePlugin(ctx, "fixture", set); err == nil || !strings.Contains(err.Error(), "sorts before") {
		t.Fatalf("a migration numbered below an applied one was not refused: %v", err)
	}
	delete(set, "002_b.sql")
	delete(set, "004_d.sql")
	if err := db.MigratePlugin(ctx, "fixture", set); err == nil {
		t.Fatal("a database with migrations unknown to the binary was accepted")
	}

	versions, err := db.SchemaVersions(ctx)
	if err != nil || versions.Plugins["fixture"] != 3 || versions.Store == 0 {
		t.Fatalf("unexpected schema versions %+v: %v", versions, err)
	}

	// A CRLF history.sql (as from a Windows checkout) keeps clean names and pairs with later files.
	crlf := fstest.MapFS{
		"baseline.sql": {Data: []byte("CREATE TABLE crlf_a (id INTEGER);\r\nCREATE TABLE crlf_b (id INTEGER);\r\n")},
		"history.sql":  {Data: []byte("-- migration: 001_a.sql\r\nCREATE TABLE crlf_a (id INTEGER);\r\n\r\n-- migration: 002_b.sql\r\nCREATE TABLE crlf_b (id INTEGER);\r\n")},
		"003_c.sql":    table("crlf_c"),
	}
	if err := db.MigratePlugin(ctx, "crlf", crlf); err != nil {
		t.Fatalf("baseline + incremental with CRLF history: %v", err)
	}
	if err := db.MigratePlugin(ctx, "crlf", crlf); err != nil {
		t.Fatalf("re-running CRLF history: %v", err)
	}
	var names []string
	rows, err := db.ReadDB.QueryContext(ctx, "SELECT name FROM schema_migrations WHERE scope='crlf' ORDER BY name")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		names = append(names, name)
	}
	if !slices.Equal(names, []string{"001_a.sql", "002_b.sql", "003_c.sql"}) {
		t.Fatalf("recorded CRLF migration names = %q", names)
	}
}
