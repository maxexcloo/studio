package core

import (
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestDailyAllowanceRunsFromLocalMidnightAndSkipsCancelledAndFailed(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	zone := time.FixedZone("AEST", 10*60*60)
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, zone)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source)
			VALUES (1,?,'single','image','ready','reef','x',0,'explore')`, a.ID); err != nil {
			return err
		}
		// Yesterday evening, today after midnight (still yesterday in UTC), a cancelled one and a failed one.
		for i, job := range []struct {
			status string
			at     time.Time
		}{{"done", now.Add(-10 * time.Hour)}, {"done", now.Add(-8 * time.Hour)}, {"cancelled", now.Add(-time.Hour)}, {"failed", now.Add(-time.Hour)}} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,?,'image','fixture-image','{}',?,?,?)`, i+1, a.ID, job.status, job.at.UnixMilli(), job.at.UnixMilli()); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (1,?)", i+1); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{Store: db, Core: dreamtest.Tasted(db, nil), ImageLimit: 5}
	var q wire.Quota
	err = db.Read(ctx, func(tx *sql.Tx) error {
		q, err = s.Allowance(ctx, tx, a.ID, wire.Personal{}, "image", now)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if q.Used != 1 || q.Admitted != 1 {
		t.Fatalf("today should count the one finished job since local midnight: %+v", q)
	}
}
