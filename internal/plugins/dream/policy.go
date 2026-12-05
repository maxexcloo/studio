package dream

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type policy struct {
	ImageLimit int `json:"imageLimit"`
	VideoLimit int `json:"videoLimit"`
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
}

func (q quota) available() int {
	return max(0, min(q.Limit-q.Used, q.Ceiling-q.Admitted))
}

func (s *service) readPolicy(ctx context.Context, tx *sql.Tx) (policy, error) {
	var limits policy
	err := tx.QueryRowContext(ctx, "SELECT image_limit,video_limit FROM dream_policy WHERE id=1").Scan(&limits.ImageLimit, &limits.VideoLimit)
	if errors.Is(err, sql.ErrNoRows) {
		return policy{ImageLimit: s.ImageLimit, VideoLimit: s.VideoLimit}, nil
	}
	return limits, err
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

func (s *service) allowance(ctx context.Context, tx *sql.Tx, account int64, kind string, now time.Time) (quota, error) {
	start := now.UTC().Truncate(24 * time.Hour)
	rules, err := s.readPolicy(ctx, tx)
	if err != nil {
		return quota{}, err
	}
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
	var extra int
	err = tx.QueryRowContext(ctx, `SELECT
		coalesce((SELECT extra FROM dream_quota WHERE account_id=?1 AND kind=?2 AND day=?3),0),
		count(j.id),
		count(CASE WHEN j.id>coalesce((SELECT last_job_id FROM dream_quota_resets WHERE account_id=?1 AND kind=?2 AND day=?3),0) THEN 1 END)
		FROM jobs j JOIN dream_jobs d ON d.job_id=j.id
		WHERE j.account_id=?1 AND j.kind IN (?2,'cloud.'||?2) AND j.created_at>=?4 AND j.created_at<?5`,
		account, kind, start.Format(time.DateOnly), start.UnixMilli(), start.Add(24*time.Hour).UnixMilli()).Scan(&extra, &q.Admitted, &q.Used)
	q.Limit += extra
	q.Ceiling += extra
	return q, err
}

func (s *service) getPolicy(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		replyError(w, store.ErrForbidden)
		return
	}
	var value policy
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		var err error
		value, err = s.readPolicy(r.Context(), tx)
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, value)
	}
}

func (s *service) setPolicy(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		replyError(w, store.ErrForbidden)
		return
	}
	var value policy
	if !plugin.Decode(w, r, &value) {
		return
	}
	if !validLimit(value.ImageLimit) || !validLimit(value.VideoLimit) {
		plugin.Problem(w, http.StatusBadRequest, "Dream limits must be between zero and 10,000")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_policy VALUES (1,?,?) ON CONFLICT(id)
			DO UPDATE SET image_limit=excluded.image_limit,video_limit=excluded.video_limit`, value.ImageLimit, value.VideoLimit)
		return err
	})
	if replyError(w, err) {
		// Admission always reads the committed policy, including when a restock was already due.
		_ = s.startup(s.Context)
		s.Publish(a.ID, "quota", map[string]any{"policy": value})
		plugin.JSON(w, http.StatusOK, value)
	}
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
	now := time.Now().UTC()
	start := now.Truncate(24 * time.Hour)
	var q quota
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		q, err = s.allowance(ctx, tx, a.ID, input.Kind, now)
		if err != nil {
			return err
		}
		if q.Limit == 0 || q.Used < q.Limit || q.Admitted >= q.Ceiling {
			return errConflict
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_quota_resets(account_id,day,kind,last_job_id)
			SELECT ?1,?2,?3,max(j.id) FROM jobs j JOIN dream_jobs d ON d.job_id=j.id WHERE j.account_id=?1
			AND j.kind IN (?3,'cloud.'||?3) AND j.created_at>=?4 AND j.created_at<?5
			ON CONFLICT(account_id,day,kind) DO UPDATE SET last_job_id=excluded.last_job_id`,
			a.ID, start.Format(time.DateOnly), input.Kind, start.UnixMilli(), start.Add(24*time.Hour).UnixMilli())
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
