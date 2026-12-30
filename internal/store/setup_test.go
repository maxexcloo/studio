package store_test

import (
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestSetupIsDoneOnlyInAStudioAlreadyInUse(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	for name, c := range map[string]struct {
		file string
		done bool
	}{
		"new":      {filepath.Join(t.TempDir(), "studio.sqlite"), false},
		"upgraded": {testsqlite.DatabaseBefore(t, "125", "INSERT INTO accounts(subject,name) VALUES ('local','Studio')"), true},
	} {
		db, err := store.Open(ctx, c.file)
		if err != nil {
			t.Fatal(err)
		}
		done := false
		if _, err := db.Settings.Setting(ctx, "setup", &done); err != nil || done != c.done {
			t.Errorf("%s: setup done %v (%v), want %v", name, done, err, c.done)
		}
		db.Close()
	}
}
