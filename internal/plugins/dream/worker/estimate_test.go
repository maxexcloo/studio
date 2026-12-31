package worker

import (
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// Outside its hours Dream starts nothing and says when it does; inside them it goes on.
func TestDreamKeepsToItsHours(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,0,'exploring','{}')", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	at := time.Duration(now.Hour()) * time.Hour
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Enabled: func(string) bool { return false },
		ImageLimit: 10, UnseenLimit: 1000, Scheduler: core.NewScheduler(),
		Radiance: radiance.New("http://127.0.0.1:1", "")})
	status := func(hours upkeep.Window) (message string, resumes int64) {
		t.Helper()
		s.Hours = hours
		if err := s.step(ctx, a.ID); err != nil && err != core.ErrRetry {
			t.Log(err)
		}
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT error,resumes_at FROM dream_accounts WHERE account_id=?", a.ID).Scan(&message, &resumes)
		}); err != nil {
			t.Fatal(err)
		}
		return message, resumes
	}
	day := 24 * time.Hour
	closed := upkeep.Window{From: (at + 3*time.Hour) % day, To: (at + 5*time.Hour) % day, Location: time.UTC}
	if message, resumes := status(closed); message != "Waiting for Dream's Hours" || resumes != closed.Next(now).UnixMilli() {
		t.Fatalf("outside its hours Dream says %q until %v", message, time.UnixMilli(resumes))
	}
	if message, _ := status(upkeep.Window{From: (at + 22*time.Hour) % day, To: (at + 3*time.Hour) % day, Location: time.UTC}); message == "Waiting for Dream's Hours" {
		t.Fatal("Dream waits inside its hours")
	}
}
