package library

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func TestApplyAppearancePreferencesSeedsAsAnInstruction(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := (library{Services: plugin.Services{Store: db}}).seed(ctx); err != nil {
		t.Fatal(err)
	}
	var kind string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT kind FROM library_items WHERE id='appearance-preferences'").Scan(&kind)
	}); err != nil || kind != "templates" {
		t.Fatalf("Apply Appearance Preferences: %q %v", kind, err)
	}
}
