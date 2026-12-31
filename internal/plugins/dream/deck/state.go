package deck

import (
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func (s *Service) State(ctx context.Context, a accounts.Account, _ plugin.None) (wire.StateView, error) {
	rules := s.Settings
	now := time.Now()
	start, tomorrow := core.LocalDay(now)
	out := wire.StateView{Locked: []string{}, Limits: wire.Limits{ImageLimit: rules.ImageLimit, VideoLimit: rules.VideoLimit, UnseenLimit: rules.UnseenLimit}, ResetsAt: tomorrow}
	var cloudToday int
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if out.AccountState, err = s.ReadState(ctx, tx, a); err != nil {
			return err
		}
		if out.Image, err = s.Allowance(ctx, tx, a.ID, out.Effective, "image", now); err != nil {
			return err
		}
		if out.Video, err = s.Allowance(ctx, tx, a.ID, out.Effective, "video", now); err != nil {
			return err
		}
		if out.Counts, err = s.Deck(ctx, tx, a.ID); err != nil {
			return err
		}
		out.Allocation = out.OwnLimits
		if out.Today, err = MadeToday(ctx, tx, a.ID, now); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+core.TodaysJobs+` AND j.provider='cloud'`, a.ID, nil, start.UnixMilli(), tomorrow.UnixMilli()).
			Scan(&cloudToday); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT (SELECT since FROM dream_visits WHERE account_id=?)", a.ID).Scan(&out.LastVisit)
	})
	if err != nil {
		return wire.StateView{}, err
	}
	if rules.Override == "off" {
		out.Locked = append(out.Locked, "paused")
	} else if out.Held {
		// Only shown so: the saved status stands again once an administrator resumes Dream.
		out.Status, out.Error, out.ResumesAt = core.Paused, "Paused by an Administrator", 0
	}
	// A kind without a model for Dream offers no limit.
	if !s.Runs(ctx, "image", s.Home(ctx, out.AccountState, "image")) {
		out.Limits.ImageLimit, out.Image = 0, wire.Quota{}
	}
	if !s.Runs(ctx, "video", s.Home(ctx, out.AccountState, "video")) {
		out.Limits.VideoLimit, out.Video = 0, wire.Quota{}
	}
	out.Ready, out.Pending = out.Counts.Image.Ready+out.Counts.Video.Ready, out.Counts.Image.Pending+out.Counts.Video.Pending
	out.Cloud = s.cloudStatusOf(ctx, out.AccountState, cloudToday)
	return out, nil
}

// cloudStatusOf is Dream's cloud status, or nil where the account has no cloud model to use.
func (s *Service) cloudStatusOf(ctx context.Context, state wire.AccountState, today int) *wire.CloudStatus {
	if !state.CloudAllowed || len(s.ModelsFor(ctx, "image", provenance.ProviderCloud))+len(s.ModelsFor(ctx, "video", provenance.ProviderCloud)) == 0 {
		return nil
	}
	held, resets := s.CloudHeld(ctx, state)
	status := &wire.CloudStatus{Today: today, Held: held}
	if held && !resets.IsZero() {
		status.ResetsAt = &resets
	}
	return status
}

// MadeToday is the mix of today's use of the daily limit, by kind: the jobs allowance counts as
// used, by their card's group.
func MadeToday(ctx context.Context, tx *sql.Tx, account int64, now time.Time) (map[string]wire.Split, error) {
	start, end := core.LocalDay(now)
	rows, err := tx.QueryContext(ctx, `SELECT j.kind,c.source,count(*) FROM dream_cards c JOIN `+core.TodaysJobs+` AND d.card_id=c.id AND `+core.SinceReset+`
		GROUP BY j.kind,c.source`, account, start.Unix()/86400, start.UnixMilli(), end.UnixMilli())
	if err != nil {
		return nil, err
	}
	out := map[string]wire.Split{"image": {}, "video": {}}
	_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var kind, source string
		var n int
		if err := rows.Scan(&kind, &source, &n); err != nil {
			return none, err
		}
		s := out[kind]
		switch core.Category(source) {
		case "new":
			s.New += n
		case "comparison":
			s.Comparison += n
		case "existing":
			s.Existing += n
		}
		out[kind] = s
		return none, nil
	})
	return out, err
}
