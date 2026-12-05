package dream

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// policy is the administrator's Dream policy for every account.
type policy struct {
	ImageLimit  int  `json:"imageLimit"`
	VideoLimit  int  `json:"videoLimit"`
	UnseenLimit int  `json:"unseenLimit"`
	HardCeiling bool `json:"hardCeiling"`
	// Override forces Dream on or off for every account; empty leaves each account's choice.
	Override           string `json:"override"`
	ImageIdleMinutes   int    `json:"imageIdleMinutes"`
	ImageSwitchMinutes int    `json:"imageSwitchMinutes"`
	VideoIdleMinutes   int    `json:"videoIdleMinutes"`
	// version counts the policy's saves, 0 before the first.
	version int64
}

// versionedPolicy is the policy with its version; a change naming a version saves only over it.
type versionedPolicy struct {
	policy
	Version *int64 `json:"version,omitempty"`
}

const maxDelayMinutes = 120

func (p policy) valid() bool {
	delays := []int{p.ImageIdleMinutes, p.ImageSwitchMinutes, p.VideoIdleMinutes}
	return validLimit(p.ImageLimit) && validLimit(p.VideoLimit) && p.UnseenLimit >= 0 && p.UnseenLimit <= 2000 &&
		(p.Override == "" || p.Override == "on" || p.Override == "off") &&
		slices.Min(delays) >= 0 && slices.Max(delays) <= maxDelayMinutes
}

func (p policy) idle(kind string) time.Duration {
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
}

func (q quota) available() int {
	if !q.Hard {
		return max(0, q.Limit-q.Used)
	}
	return max(0, min(q.Limit-q.Used, q.Ceiling-q.Admitted))
}

func (s *service) readPolicy(ctx context.Context, tx *sql.Tx) (policy, error) {
	limits := policy{ImageLimit: s.ImageLimit, VideoLimit: s.VideoLimit, UnseenLimit: 60, HardCeiling: true,
		ImageSwitchMinutes: 5, VideoIdleMinutes: 5}
	err := tx.QueryRowContext(ctx, `SELECT image_limit,video_limit,coalesce(unseen_limit,?),coalesce(hard_ceiling,?),coalesce(override,?),
		coalesce(image_idle_minutes,?),coalesce(image_switch_minutes,?),coalesce(video_idle_minutes,?),version FROM dream_policy WHERE id=1`,
		limits.UnseenLimit, limits.HardCeiling, limits.Override, limits.ImageIdleMinutes, limits.ImageSwitchMinutes, limits.VideoIdleMinutes).
		Scan(&limits.ImageLimit, &limits.VideoLimit, &limits.UnseenLimit, &limits.HardCeiling, &limits.Override,
			&limits.ImageIdleMinutes, &limits.ImageSwitchMinutes, &limits.VideoIdleMinutes, &limits.version)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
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
	q := quota{Ceiling: limit, Limit: limit, Hard: rules.HardCeiling}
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
		plugin.JSON(w, http.StatusOK, versionedPolicy{value, &value.version})
	}
}

func (s *service) setPolicy(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		replyError(w, store.ErrForbidden)
		return
	}
	var input versionedPolicy
	if !plugin.Decode(w, r, &input) {
		return
	}
	value := input.policy
	if !value.valid() {
		plugin.Problem(w, http.StatusBadRequest, "Set daily limits up to 10,000, the unseen limit up to 2,000, delays up to 120 minutes and the override to on, off or none")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if input.Version != nil {
			current, err := s.readPolicy(ctx, tx)
			if err != nil {
				return err
			}
			if current.version != *input.Version {
				return errConflict
			}
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_policy(id,image_limit,video_limit,unseen_limit,hard_ceiling,override,
			image_idle_minutes,image_switch_minutes,video_idle_minutes) VALUES (1,?,?,?,?,?,?,?,?) ON CONFLICT(id)
			DO UPDATE SET image_limit=excluded.image_limit,video_limit=excluded.video_limit,unseen_limit=excluded.unseen_limit,
			hard_ceiling=excluded.hard_ceiling,override=excluded.override,image_idle_minutes=excluded.image_idle_minutes,
			image_switch_minutes=excluded.image_switch_minutes,video_idle_minutes=excluded.video_idle_minutes,version=version+1
			RETURNING version`,
			value.ImageLimit, value.VideoLimit, value.UnseenLimit, value.HardCeiling, value.Override,
			value.ImageIdleMinutes, value.ImageSwitchMinutes, value.VideoIdleMinutes).Scan(&value.version)
	})
	if replyError(w, err) {
		// Admission always reads the committed policy, including when a restock was already due.
		_ = s.startup(s.Context)
		s.Publish(a.ID, "quota", map[string]any{"policy": value})
		plugin.JSON(w, http.StatusOK, versionedPolicy{value, &value.version})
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
		if q.Limit == 0 || q.Used < q.Limit || (q.Hard && q.Admitted >= q.Ceiling) {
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

// raise adds to an account's allowance for today, as an administrator.
func (s *service) raise(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		replyError(w, store.ErrForbidden)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Invalid account ID")
		return
	}
	var input struct {
		Kind       string
		Additional int
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(s.models(input.Kind, store.BackendRadiance))+len(s.models(input.Kind, store.BackendCloud)) == 0 || input.Additional <= 0 || input.Additional > 1000 {
		plugin.Problem(w, 400, "Choose a configured kind and raise today’s limit by 1 to 1,000")
		return
	}
	ctx := r.Context()
	if _, err = s.Store.EnabledAccount(ctx, id); !replyError(w, err) {
		return
	}
	now := time.Now()
	var q quota
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_quota VALUES (?,?,?,?)
			ON CONFLICT(account_id,day,kind) DO UPDATE SET extra=extra+excluded.extra`,
			id, now.UTC().Format(time.DateOnly), input.Kind, input.Additional)
		if err != nil {
			return err
		}
		q, err = s.allowance(ctx, tx, id, input.Kind, now)
		return err
	})
	if replyError(w, err) {
		s.Publish(id, "quota", map[string]any{"kind": input.Kind, "quota": q})
		s.signal(id)
		plugin.JSON(w, 200, q)
	}
}
