package dream

import (
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Make Images or Videos off reads as a daily limit of 0, and Never Pause as a pause of 0.
func TestMergedChoicesCarryOver(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	// 145 moves Taste's old cast into Dream's cards.
	if err := db.MigratePlugin(ctx, "taste", os.DirFS("../taste/migrations")); err != nil {
		t.Fatal(err)
	}
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "dream", testsqlite.MigrationsBefore(t, sub, "146")); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,settings) VALUES (?,'{"images":true,"videos":false,"neverPause":true,"pauseAfterUnseenImages":300,"mixNew":70}')`, a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_allocations VALUES (?,20,30)", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", sub); err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Enabled: func(string) bool { return false }}
	s.settings.ImageLimit, s.settings.VideoLimit, s.settings.UnseenLimit = 200, 100, 1000
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if image, video := state.limits.of(s.settings, "image"), state.limits.of(s.settings, "video"); image != 20 || video != 0 {
			t.Errorf("daily limits are %d and %d, want 20 and 0", image, video)
		}
		if e := state.Effective; e.PauseAfterUnseenImages != 0 || e.PauseAfterUnseenVideos != 0 || e.MixNew != 70 {
			t.Errorf("settings did not carry over: %+v", e)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
