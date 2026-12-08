package store

import (
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestMigrationNamesIncrease(t *testing.T) {
	core, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := CheckMigrationNames(core); err != nil {
		t.Error(err)
	}
	plugins, err := fs.Glob(os.DirFS("../plugins"), "*/migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	library, err := fs.Glob(os.DirFS(".."), "library/migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := CheckMigrationNames(library); err != nil {
		t.Error(err)
	}
	sets := map[string][]string{}
	for _, name := range plugins {
		dir := path.Dir(name)
		sets[dir] = append(sets[dir], name)
	}
	for dir, names := range sets {
		if err := CheckMigrationNames(names); err != nil {
			t.Errorf("%s: %v", dir, err)
		}
	}
	for _, bad := range [][]string{{"001_a.sql", "001_b.sql"}, {"0015_b.sql", "002_a.sql"}, {"next.sql"}} {
		if CheckMigrationNames(bad) == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

func TestMigrationsApplyByName(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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

	// A plugin counted by version before names were recorded applies only what follows.
	if _, err := db.write.ExecContext(ctx, "INSERT INTO plugin_migrations VALUES ('counted', 2)"); err != nil {
		t.Fatal(err)
	}
	counted := fstest.MapFS{"001_a.sql": table("counted_a"), "002_b.sql": table("counted_a"), "003_c.sql": table("counted_c")}
	if err := db.MigratePlugin(ctx, "counted", counted); err != nil {
		t.Fatalf("a counted plugin re-ran its migrations: %v", err)
	}
	versions, err := db.SchemaVersions(ctx)
	if err != nil || versions.Plugins["counted"] != 3 || versions.Plugins["fixture"] != 3 || versions.Store == 0 {
		t.Fatalf("unexpected schema versions %+v: %v", versions, err)
	}
}

func TestStoreBootstrapsFromUserVersion(t *testing.T) {
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "studio.sqlite")
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	core, _ := fs.Glob(migrations, "migrations/*.sql")
	// Simulate a database from before migrations were recorded by name.
	if _, err := db.write.ExecContext(ctx, "DROP TABLE schema_migrations"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.write.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", len(core))); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if db, err = Open(ctx, file); err != nil {
		t.Fatalf("an existing database re-ran its migrations: %v", err)
	}
	defer db.Close()
	if versions, err := db.SchemaVersions(ctx); err != nil || versions.Store != len(core) {
		t.Fatalf("bootstrap recorded %+v: %v", versions, err)
	}
}

// Deleting an item or a Dream card must find what references it by index, since a scan of a
// table that grows with the gallery holds the only write connection.
func TestDeletesSearchReferencesByIndex(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	dirs, err := fs.Glob(os.DirFS("../plugins"), "*/migrations")
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range dirs {
		if err := db.MigratePlugin(ctx, path.Dir(dir), os.DirFS(filepath.Join("../plugins", dir))); err != nil {
			t.Fatal(err)
		}
	}
	for _, statement := range []string{"DELETE FROM media WHERE id=1", "DELETE FROM dream_cards WHERE id=1"} {
		rows, err := db.read.QueryContext(ctx, "EXPLAIN QUERY PLAN "+statement)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			// dream_steers holds at most one row per account.
			if strings.HasPrefix(detail, "SCAN ") && detail != "SCAN dream_steers" {
				t.Errorf("%s: %s", statement, detail)
			}
		}
		rows.Close()
	}
}
