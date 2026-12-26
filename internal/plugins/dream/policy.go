package dream

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// idle is how long the queue stays idle before Dream makes anything.
func (p settings) idle() time.Duration { return time.Duration(p.IdleMinutes) * time.Minute }

type allocation struct {
	ImageLimit *int `json:"imageLimit"`
	VideoLimit *int `json:"videoLimit"`
}

type quota struct {
	Limit    int `json:"limit"`
	Ceiling  int `json:"ceiling"`
	Used     int `json:"used"`
	Admitted int `json:"admitted"`
}

func (q quota) available() int {
	return max(0, min(q.Limit-q.Used, q.Ceiling-q.Admitted))
}

func readAllocation(ctx context.Context, tx *sql.Tx, account int64) (allocation, error) {
	var value allocation
	err := tx.QueryRowContext(ctx, "SELECT image_limit,video_limit FROM dream_allocations WHERE account_id=?", account).
		Scan(&value.ImageLimit, &value.VideoLimit)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return value, err
}

// localDay is the day holding now, midnight to midnight in now's time zone, which is Studio's own
// (TZ) for time.Now.
func localDay(now time.Time) (start, end time.Time) {
	y, m, d := now.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, now.Location()), time.Date(y, m, d+1, 0, 0, 0, 0, now.Location())
}

// todaysJobs are the jobs Dream started for an account (?1) in a day (from ?3 until ?4) that count
// towards its daily limit, and sinceReset those of them started since Reset Limit that day (?2).
const (
	todaysJobs = `jobs j JOIN dream_jobs d ON d.job_id=j.id
		WHERE j.account_id=?1 AND j.created_at>=?3 AND j.created_at<?4 AND j.status NOT IN ('cancelled','failed')`
	sinceReset = `j.id>coalesce((SELECT last_job_id FROM dream_quota_resets WHERE account_id=?1 AND kind=j.kind AND day=?2),0)`
)

func (s *service) allowance(ctx context.Context, tx *sql.Tx, account int64, kind string, now time.Time) (quota, error) {
	start, end := localDay(now)
	rules := s.settings
	byAccount, err := readAllocation(ctx, tx, account)
	if err != nil {
		return quota{}, err
	}
	limit, preferred := rules.ImageLimit, byAccount.ImageLimit
	if kind == "video" {
		limit, preferred = rules.VideoLimit, byAccount.VideoLimit
	}
	q := quota{Ceiling: limit, Limit: limit}
	if preferred != nil {
		q.Limit = min(q.Limit, *preferred)
	}
	err = tx.QueryRowContext(ctx, `SELECT count(j.id),count(CASE WHEN `+sinceReset+` THEN 1 END) FROM `+todaysJobs+` AND j.kind=?5`,
		account, start.Unix()/86400, start.UnixMilli(), end.UnixMilli(), kind).Scan(&q.Admitted, &q.Used)
	return q, err
}

func validLimit(n int) bool { return n >= 0 && n <= 10_000 }

func (s *service) setAllocation(ctx context.Context, a store.Account, in allocation) (allocation, error) {
	if (in.ImageLimit != nil && !validLimit(*in.ImageLimit)) || (in.VideoLimit != nil && !validLimit(*in.VideoLimit)) {
		return allocation{}, plugin.ToolError{Message: "Dream allocations must be between zero and 10,000"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_allocations VALUES (?,?,?) ON CONFLICT(account_id)
			DO UPDATE SET image_limit=excluded.image_limit,video_limit=excluded.video_limit`, a.ID, in.ImageLimit, in.VideoLimit)
		return err
	})
	if err == nil {
		quotaChanged.Publish(s.Publish, a.ID, quotaChange{Allocation: &in})
		s.signal(a.ID)
	}
	return in, err
}

type kindForm struct {
	Kind string `json:"kind"`
}

func (s *service) resetLimit(ctx context.Context, a store.Account, in kindForm) (quota, error) {
	if in.Kind != "image" && in.Kind != "video" {
		return quota{}, plugin.ToolError{Message: "Choose image or video"}
	}
	now := time.Now()
	start, end := localDay(now)
	var q quota
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		q, err = s.allowance(ctx, tx, a.ID, in.Kind, now)
		if err != nil {
			return err
		}
		if q.Limit == 0 || q.Used < q.Limit || q.Admitted >= q.Ceiling {
			return errConflict
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_quota_resets(account_id,day,kind,last_job_id)
			SELECT ?1,?2,?3,max(j.id) FROM jobs j JOIN dream_jobs d ON d.job_id=j.id WHERE j.account_id=?1
			AND j.kind=?3 AND j.created_at>=?4 AND j.created_at<?5
			ON CONFLICT(account_id,day,kind) DO UPDATE SET last_job_id=excluded.last_job_id`,
			a.ID, start.Unix()/86400, in.Kind, start.UnixMilli(), end.UnixMilli())
		if err == nil {
			q.Used = 0
		}
		return err
	})
	if errors.Is(err, errConflict) {
		return quota{}, plugin.Refuse(http.StatusConflict, "Reach your allocation before resetting it. The administrator’s daily ceiling still applies.")
	}
	if err == nil {
		quotaChanged.Publish(s.Publish, a.ID, quotaChange{Kind: in.Kind, Quota: &q})
		s.signal(a.ID)
	}
	return q, err
}

// quotaChange is an account's new daily allocation, or a kind's count started afresh.
type quotaChange struct {
	Allocation *allocation `json:"allocation,omitempty"`
	Kind       string      `json:"kind,omitempty"`
	Quota      *quota      `json:"quota,omitempty"`
}

var quotaChanged = events.Of[quotaChange]("dream.quota")
