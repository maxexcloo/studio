package core

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func readAllocation(ctx context.Context, tx *sql.Tx, account int64) (wire.Allocation, error) {
	var value wire.Allocation
	err := tx.QueryRowContext(ctx, "SELECT image_limit,video_limit FROM dream_allocations WHERE account_id=?", account).
		Scan(&value.ImageLimit, &value.VideoLimit)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return value, err
}

// LocalDay is the day holding now, midnight to midnight in now's time zone, which is Studio's own
// (TZ) for time.Now.
func LocalDay(now time.Time) (start, end time.Time) {
	y, m, d := now.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, now.Location()), time.Date(y, m, d+1, 0, 0, 0, 0, now.Location())
}

// TodaysJobs are the jobs Dream started for an account (?1) in a day (from ?3 until ?4) that count
// towards its daily limit, which one made again (remade) leaves to that other, and SinceReset those of them started since Reset Limit that day (?2).
const (
	TodaysJobs = `jobs j JOIN dream_jobs d ON d.job_id=j.id
		WHERE j.account_id=?1 AND j.created_at>=?3 AND j.created_at<?4 AND j.status NOT IN ('cancelled','failed') AND NOT d.remade`
	SinceReset = `j.id>coalesce((SELECT last_job_id FROM dream_quota_resets WHERE account_id=?1 AND kind=j.kind AND day=?2),0)`
)

// Videos start lending their limit once lendAfter wait unseen, up to lendMost of it lendOver later.
const (
	lendAfter = 40
	lendOver  = 60
	lendMost  = .75
)

// Allowance is what an account may make of a kind today. Videos slow as those waiting unseen pile up,
// lending what is left of their limit to images, unless p never pauses videos or makes only one kind.
func (s *Service) Allowance(ctx context.Context, tx *sql.Tx, account int64, p wire.Personal, kind string, now time.Time) (wire.Quota, error) {
	q, err := s.OwnAllowance(ctx, tx, account, kind, now)
	if err != nil || p.PauseAfterUnseenVideos == 0 {
		return q, err
	}
	other := "video"
	if kind == "video" {
		other = "image"
	}
	image, err := s.OwnAllowance(ctx, tx, account, other, now)
	if err != nil {
		return q, err
	}
	video := q
	if kind == "image" {
		image, video = q, image
	}
	var waiting int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards c WHERE c.account_id=? AND c.kind='video' AND c.status='ready' AND NOT `+Apart, account).
		Scan(&waiting); err != nil || image.Limit == 0 {
		return q, err
	}
	q.Lent = lent(image, video, waiting)
	if kind == "video" {
		q.Limit -= q.Lent
	} else {
		q.Limit, q.Ceiling = q.Limit+q.Lent, q.Ceiling+q.Lent
	}
	return q, nil
}

// lent is how much of today's video limit images have with waiting videos unseen: only what videos
// haven't used, and never less than images already took.
func lent(image, video wire.Quota, waiting int) int {
	share := min(1, max(0, float64(waiting-lendAfter)/lendOver)) * lendMost
	return min(max(int(share*float64(video.Limit)), image.Used-image.Limit, 0), max(0, video.Limit-video.Used))
}

func (s *Service) OwnAllowance(ctx context.Context, tx *sql.Tx, account int64, kind string, now time.Time) (wire.Quota, error) {
	start, end := LocalDay(now)
	rules := s.Settings
	byAccount, err := readAllocation(ctx, tx, account)
	if err != nil {
		return wire.Quota{}, err
	}
	q := wire.Quota{Ceiling: wire.Allocation{}.Of(rules, kind), Limit: byAccount.Of(rules, kind)}
	err = tx.QueryRowContext(ctx, `SELECT count(j.id),count(CASE WHEN `+SinceReset+` THEN 1 END) FROM `+TodaysJobs+` AND j.kind=?5`,
		account, start.Unix()/86400, start.UnixMilli(), end.UnixMilli(), kind).Scan(&q.Admitted, &q.Used)
	return q, err
}

func validLimit(n int) bool { return n >= 0 && n <= 10_000 }

func (s *Service) SetAllocation(ctx context.Context, a accounts.Account, in wire.Allocation) (wire.Allocation, error) {
	if (in.ImageLimit != nil && !validLimit(*in.ImageLimit)) || (in.VideoLimit != nil && !validLimit(*in.VideoLimit)) {
		return wire.Allocation{}, plugin.ToolError{Message: "Dream allocations must be between zero and 10,000"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_allocations VALUES (?,?,?) ON CONFLICT(account_id)
			DO UPDATE SET image_limit=excluded.image_limit,video_limit=excluded.video_limit`, a.ID, in.ImageLimit, in.VideoLimit)
		return err
	})
	if err == nil {
		quotaChanged.Publish(s.Publish, a.ID, wire.QuotaChange{Allocation: &in})
		s.Signal(a.ID)
	}
	return in, err
}

func (s *Service) ResetLimit(ctx context.Context, a accounts.Account, in wire.KindForm) (wire.Quota, error) {
	if in.Kind != "image" && in.Kind != "video" {
		return wire.Quota{}, plugin.ToolError{Message: "Choose image or video"}
	}
	now := time.Now()
	start, end := LocalDay(now)
	var q wire.Quota
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		q, err = s.Allowance(ctx, tx, a.ID, state.Effective, in.Kind, now)
		if err != nil {
			return err
		}
		if q.Limit == 0 || q.Used < q.Limit || q.Admitted >= q.Ceiling {
			return ErrConflict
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
	if errors.Is(err, ErrConflict) {
		return wire.Quota{}, plugin.Refuse(http.StatusConflict, "Reach your allocation before resetting it. The administrator’s daily ceiling still applies.")
	}
	if err == nil {
		quotaChanged.Publish(s.Publish, a.ID, wire.QuotaChange{Kind: in.Kind, Quota: &q})
		s.Signal(a.ID)
	}
	return q, err
}

var quotaChanged = events.Of[wire.QuotaChange]("dream.quota")

// Category is what of a day a card's source counts to: what Dream came up with itself, new ideas and the
// first clip of a picture; comparisons; or what the person asked for or Dream once made of what they had.
func Category(source string) string {
	switch source {
	case "comparison":
		return source
	case "explore", "taste", "project", "animate", "character":
		return "new"
	}
	return "asked"
}
