package dream

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// idle is how long the queue stays idle before Dream makes the kind.
func (p settings) idle(kind string) time.Duration {
	if kind == "video" {
		return time.Duration(p.VideoIdleMinutes) * time.Minute
	}
	return time.Duration(p.ImageIdleMinutes) * time.Minute
}

type allocation struct {
	ImageLimit *int `json:"imageLimit"`
	VideoLimit *int `json:"videoLimit"`
}

type quota struct {
	Limit    int `json:"limit"`
	Ceiling  int `json:"ceiling"`
	Used     int `json:"used"`
	Admitted int `json:"admitted"`
	// Hard makes the ceiling count every admission, so Reset Limit cannot pass it.
	Hard bool `json:"hard"`
	// Unlimited is an administrator's No Daily Limit, which passes the limit and the ceiling.
	Unlimited bool `json:"unlimited"`
}

func (q quota) available() int {
	if q.Unlimited {
		return math.MaxInt32
	}
	if !q.Hard {
		return max(0, q.Limit-q.Used)
	}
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
	q := quota{Ceiling: limit, Limit: limit, Hard: rules.HardCeiling}
	if preferred != nil {
		q.Limit = min(q.Limit, *preferred)
	}
	err = tx.QueryRowContext(ctx, `SELECT
		count(j.id),
		count(CASE WHEN j.id>coalesce((SELECT last_job_id FROM dream_quota_resets WHERE account_id=?1 AND kind=?2 AND day=?3),0) THEN 1 END)
		FROM jobs j JOIN dream_jobs d ON d.job_id=j.id
		WHERE j.account_id=?1 AND j.kind=?2 AND j.created_at>=?4 AND j.created_at<?5 AND j.status NOT IN ('cancelled','failed')`,
		account, kind, start.Unix()/86400, start.UnixMilli(), end.UnixMilli()).Scan(&q.Admitted, &q.Used)
	if err != nil {
		return q, err
	}
	err = tx.QueryRowContext(ctx, `SELECT coalesce((SELECT json_extract(d.settings,'$.noDailyLimit') FROM dream_accounts d
		JOIN accounts a ON a.id=d.account_id WHERE d.account_id=? AND a.role=?),0)`, account, store.Administrator).Scan(&q.Unlimited)
	return q, err
}

func validLimit(n int) bool { return n >= 0 && n <= 10_000 }

func (s *service) setAllocation(w http.ResponseWriter, r *http.Request, a store.Account) {
	var value allocation
	if !plugin.Decode(w, r, &value) {
		return
	}
	if (value.ImageLimit != nil && !validLimit(*value.ImageLimit)) || (value.VideoLimit != nil && !validLimit(*value.VideoLimit)) {
		plugin.Problem(w, http.StatusBadRequest, "Dream allocations must be between zero and 10,000")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_allocations VALUES (?,?,?) ON CONFLICT(account_id)
			DO UPDATE SET image_limit=excluded.image_limit,video_limit=excluded.video_limit`, a.ID, value.ImageLimit, value.VideoLimit)
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "quota", map[string]any{"allocation": value})
		s.signal(a.ID)
		plugin.JSON(w, http.StatusOK, value)
	}
}

func (s *service) resetLimit(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Kind string `json:"kind"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Kind != "image" && input.Kind != "video" {
		plugin.Problem(w, http.StatusBadRequest, "Choose image or video")
		return
	}
	ctx := r.Context()
	now := time.Now()
	start, end := localDay(now)
	var q quota
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		q, err = s.allowance(ctx, tx, a.ID, input.Kind, now)
		if err != nil {
			return err
		}
		if q.Unlimited || q.Limit == 0 || q.Used < q.Limit || (q.Hard && q.Admitted >= q.Ceiling) {
			return errConflict
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_quota_resets(account_id,day,kind,last_job_id)
			SELECT ?1,?2,?3,max(j.id) FROM jobs j JOIN dream_jobs d ON d.job_id=j.id WHERE j.account_id=?1
			AND j.kind=?3 AND j.created_at>=?4 AND j.created_at<?5
			ON CONFLICT(account_id,day,kind) DO UPDATE SET last_job_id=excluded.last_job_id`,
			a.ID, start.Unix()/86400, input.Kind, start.UnixMilli(), end.UnixMilli())
		if err == nil {
			q.Used = 0
		}
		return err
	})
	if errors.Is(err, errConflict) {
		plugin.Problem(w, http.StatusConflict, "Reach your allocation before resetting it. The administrator’s daily ceiling still applies.")
		return
	}
	if replyError(w, err) {
		s.Publish(a.ID, "quota", map[string]any{"kind": input.Kind, "quota": q})
		s.signal(a.ID)
		plugin.JSON(w, http.StatusOK, q)
	}
}
