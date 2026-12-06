package dream

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestIdleDreamDoesNotReadStore(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	var counts testsqlite.Counts
	db, err := testsqlite.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"), &counts)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	defer db.Close()
	defer cancel()
	// Dream's foreign key points to Taste's rating table.
	err = db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "CREATE TABLE taste_ratings(id INTEGER PRIMARY KEY)")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	migrations, _ := fs.Sub(schema, "migrations")
	if err = db.MigratePlugin(ctx, "dream", migrations); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings)
			VALUES (?,0,'exploring','{"pauseAfterUnseen":3,"mixComparisons":0}')`, a.ID); err != nil {
			return err
		}
		for range 3 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at)
				VALUES (?,'single','image','ready','fixture','fixture',0)`, a.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }, Enabled: func(string) bool { return false }},
		settings: settings{ImageLimit: 10, ImageModels: []string{"fixture"}}, scheduler: newScheduler()}
	settled := make(chan error, 1)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		s.run(ctx, s.startup, func(ctx context.Context, id int64) error {
			err := s.step(ctx, id)
			select {
			case settled <- err:
			case <-ctx.Done():
			}
			return err
		})
	}()
	defer func() { cancel(); <-finished }()
	select {
	case err := <-settled:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Dream did not process the active account on startup")
	}
	reads, writes := counts.Queries.Load(), counts.Execs.Load()
	timer := time.NewTimer(2300 * time.Millisecond)
	defer timer.Stop()
	<-timer.C
	if got := counts.Queries.Load() - reads; got != 0 {
		t.Errorf("Dream performed %d queries while idle", got)
	}
	if got := counts.Execs.Load() - writes; got != 0 {
		t.Errorf("Dream executed %d statements while idle", got)
	}
}
