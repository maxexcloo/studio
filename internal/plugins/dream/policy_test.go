package dream

import (
	"database/sql"
	"testing"
	"time"
)

func TestDailyAllowanceRunsFromLocalMidnightAndSkipsCancelledAndFailed(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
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
	s := &service{Store: db, Taste: tasted(db, nil), ImageLimit: 5}
	var q quota
	err = db.Read(ctx, func(tx *sql.Tx) error {
		q, err = s.allowance(ctx, tx, a.ID, "image", now)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if q.Used != 1 || q.Admitted != 1 {
		t.Fatalf("today should count the one finished job since local midnight: %+v", q)
	}
}

func TestOnlyAdministratorsPassTheDailyLimit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, admin := dreamStore(t)
	user, err := db.SignIn(ctx, "fixture-user", "User", false)
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil), ImageLimit: 5}
	for _, a := range []int64{admin.ID, user.ID} {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,settings) VALUES (?,'{"noDailyLimit":true}')`, a)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	unlimited := func(account int64) bool {
		var q quota
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			q, err = s.allowance(ctx, tx, account, "image", time.Now())
			return
		}); err != nil {
			t.Fatal(err)
		}
		return q.Unlimited
	}
	if !unlimited(admin.ID) || unlimited(user.ID) {
		t.Errorf("No Daily Limit should pass the limit for administrators only")
	}
}
