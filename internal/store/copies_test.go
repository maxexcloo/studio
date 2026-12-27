package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestMigrationsLeaveACopyFromBefore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := databaseBefore(t, "137", "INSERT INTO accounts(subject,name) VALUES ('local','Before')")
	start := func(sets ...PluginMigrations) error {
		t.Helper()
		db, err := Open(ctx, path)
		if err != nil {
			return err
		}
		defer db.Close()
		return db.MigratePlugins(ctx, sets)
	}
	copies := func(want int) []string {
		t.Helper()
		found, err := (&Store{path: path}).copies()
		if err != nil || len(found) != want {
			t.Fatalf("copies %v, want %d: %v", found, want, err)
		}
		return found
	}
	step := func(name string) *fstest.MapFile {
		return &fstest.MapFile{Data: []byte("CREATE TABLE " + name + " (id INTEGER);")}
	}
	plugin := fstest.MapFS{"001_a.sql": step("fixture_a")}
	set := PluginMigrations{Plugin: "fixture", Source: plugin}

	// One start copies once, and a plugin's first migrations need no copy.
	if err := start(set); err != nil {
		t.Fatal(err)
	}
	first := copies(1)[0]
	db, err := openUnmigrated(first)
	if err != nil {
		t.Fatal(err)
	}
	var name string
	if err := db.QueryRowContext(ctx, "SELECT name FROM accounts").Scan(&name); err != nil || name != "Before" {
		t.Fatalf("the copy holds %q: %v", name, err)
	}
	if applied, err := appliedMigrations(ctx, db, ""); err != nil || applied["137_prompt_history_default_off.sql"] {
		t.Fatalf("the copy is from after the migration: %v", err)
	}
	// Windows can't delete the copy while it is open.
	db.Close()
	if err := start(set); err != nil {
		t.Fatal(err)
	}
	copies(1)

	// A migration that fails is tried again at each start without pushing out the older copy.
	plugin["002_b.sql"] = &fstest.MapFile{Data: []byte("nonsense")}
	for range 3 {
		if err := start(set); err == nil {
			t.Fatal("a broken migration was applied")
		}
	}
	if kept := copies(2); kept[1] != first {
		t.Fatalf("the first copy went: %v", kept)
	}
	plugin["002_b.sql"] = step("fixture_b")
	if err := start(set); err != nil {
		t.Fatal(err)
	}
	second := copies(2)[0]

	// An older build is told which copy it can open.
	delete(plugin, "002_b.sql")
	if err := start(set); err == nil || !strings.Contains(err.Error(), "does not know") || !strings.Contains(err.Error(), second) {
		t.Fatalf("the older build says %v", err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		os.Remove(path + suffix)
	}
	if err := os.Rename(second, path); err != nil {
		t.Fatal(err)
	}
	if err := start(set); err != nil {
		t.Fatalf("the older build can't open the copy: %v", err)
	}

	for _, name := range []string{"002_b", "003_c", "004_d"} {
		plugin[name+".sql"] = step(name[4:] + "_table")
		if err := start(set); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range copies(2) {
		if path == first {
			t.Fatal("the oldest copy stayed")
		}
	}
}

func TestNewDatabaseMakesNoCopy(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "studio.sqlite")
	db, err := Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if copies, err := db.copies(); err != nil || len(copies) > 0 {
		t.Fatalf("copies %v: %v", copies, err)
	}
}

func TestStoredSettingsLeaveTheDatabaseAlone(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := databaseBefore(t, "137", "INSERT INTO studio_settings(key,value) VALUES ('server.port','9')")
	stored, err := StoredSettings(ctx, path)
	if err != nil || string(stored["server.port"]) != "9" {
		t.Fatalf("stored %v: %v", stored, err)
	}
	db, err := openUnmigrated(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if applied, err := appliedMigrations(ctx, db, ""); err != nil || applied["137_prompt_history_default_off.sql"] {
		t.Fatalf("reading the settings migrated the database: %v", err)
	}
	if none, err := StoredSettings(ctx, filepath.Join(t.TempDir(), "studio.sqlite")); err != nil || len(none) > 0 {
		t.Fatalf("no database has %v: %v", none, err)
	}
}
