package deck

import (
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestEstimateFitsRunsIntoTheHours(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	a.Role = accounts.Administrator
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Enabled: func(string) bool { return false }, Switches: config.Background{From: time.Hour, To: 7 * time.Hour},
		ImageLimit: 200, VideoLimit: 100, UnseenLimit: 1000, Scheduler: core.NewScheduler()})
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,0,'exploring','{}')", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Estimate(ctx, a, EstimateQuery{}); err != nil || got.Known || got.Accounts != 1 {
		t.Fatalf("with no runs to tell from: %+v %v", got, err)
	}
	// Images take 18 s and videos 180 s: 200 and 100 of them fill 21,600 s, six hours.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for range core.EstimateAfter {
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
	for window, want := range map[string]wire.Estimate{
		"":            {Images: 200, Videos: 100, Accounts: 1, Known: true, Upkeep: true},
		"22:00-01:00": {Images: 100, Videos: 50, Accounts: 1, Known: true},
		"23:00-05:00": {Images: 200, Videos: 100, Accounts: 1, Known: true, Upkeep: true},
	} {
		if got, err := s.Estimate(ctx, a, EstimateQuery{Window: window}); err != nil || got != want {
			t.Errorf("%s: %+v %v, want %+v", window, got, err, want)
		}
	}
	a.Role = "user"
	if _, err := s.Estimate(ctx, a, EstimateQuery{}); err == nil {
		t.Error("someone who isn't an administrator read the estimate")
	}
}
