package settings_test

import (
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestStoredSettingsLeaveTheDatabaseAlone(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := testsqlite.DatabaseBefore(t, "137", "INSERT INTO studio_settings(key,value) VALUES ('server.port','9')")
	stored, err := settings.StoredSettings(ctx, path)
	if err != nil || string(stored["server.port"]) != "9" {
		t.Fatalf("stored %v: %v", stored, err)
	}
	db, err := database.OpenUnmigrated(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var migrated bool
	if err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE name='137_prompt_history_default_off.sql')").Scan(&migrated); err != nil || migrated {
		t.Fatalf("reading the settings migrated the database: %v", err)
	}
	if none, err := settings.StoredSettings(ctx, filepath.Join(t.TempDir(), "studio.sqlite")); err != nil || len(none) > 0 {
		t.Fatalf("no database has %v: %v", none, err)
	}
}
