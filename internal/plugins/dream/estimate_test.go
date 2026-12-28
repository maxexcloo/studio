package dream

import (
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Outside its hours Dream starts nothing and says when it does; inside them it goes on.
func TestDreamKeepsToItsHours(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,0,'exploring','{}')", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	at := time.Duration(now.Hour()) * time.Hour
	s := service{Store: db, Taste: tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Enabled: func(string) bool { return false },
		ImageLimit: 10, UnseenLimit: 1000, scheduler: newScheduler(),
		Radiance: radiance.New("http://127.0.0.1:1", "")}
	status := func(hours radiance.Window) (message string, resumes int64) {
		t.Helper()
		s.hours = hours
		if err := s.step(ctx, a.ID); err != nil && err != errRetry {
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
	closed := radiance.Window{From: (at + 3*time.Hour) % day, To: (at + 5*time.Hour) % day, Location: time.UTC}
	if message, resumes := status(closed); message != "Waiting for Dream's Hours" || resumes != closed.Next(now).UnixMilli() {
		t.Fatalf("outside its hours Dream says %q until %v", message, time.UnixMilli(resumes))
	}
	if message, _ := status(radiance.Window{From: (at + 22*time.Hour) % day, To: (at + 3*time.Hour) % day, Location: time.UTC}); message == "Waiting for Dream's Hours" {
		t.Fatal("Dream waits inside its hours")
	}
}

func TestEstimateFitsRunsIntoTheHours(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	a.Role = store.Administrator
	s := service{Store: db, Taste: tasted(db, nil), Enabled: func(string) bool { return false }, Switches: config.Background{From: time.Hour, To: 7 * time.Hour},
		ImageLimit: 200, VideoLimit: 100, UnseenLimit: 1000, scheduler: newScheduler()}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,0,'exploring','{}')", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.estimate(ctx, a, estimateQuery{}); err != nil || got.Known || got.Accounts != 1 {
		t.Fatalf("with no runs to tell from: %+v %v", got, err)
	}
	// Images take 18 s and videos 180 s: 200 and 100 of them fill 21,600 s, six hours.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for range estimateAfter {
			for kind, took := range map[string]int64{"image": 18_000, "video": 180_000} {
				if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,origin,created_at,started_at,updated_at)
					VALUES (?1,?2,'fixture','{}','done','dream',?3,?3,?3+?4)`, a.ID, kind, now, took); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for window, want := range map[string]estimate{
		"":            {Images: 200, Videos: 100, Accounts: 1, Known: true, Upkeep: true},
		"22:00-01:00": {Images: 100, Videos: 50, Accounts: 1, Known: true},
		"23:00-05:00": {Images: 200, Videos: 100, Accounts: 1, Known: true, Upkeep: true},
	} {
		if got, err := s.estimate(ctx, a, estimateQuery{Window: window}); err != nil || got != want {
			t.Errorf("%s: %+v %v, want %+v", window, got, err, want)
		}
	}
	a.Role = "user"
	if _, err := s.estimate(ctx, a, estimateQuery{}); err == nil {
		t.Error("someone who isn't an administrator read the estimate")
	}
}
