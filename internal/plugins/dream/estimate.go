package dream

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type estimateQuery struct {
	// Window is the hours to estimate for, those saved when it is empty.
	Window string `json:"-" query:"window"`
}

// estimate is about how many items Dream makes in a day's hours, for everyone it runs for.
type estimate struct {
	Images int `json:"images"`
	Videos int `json:"videos"`
	// Accounts is how many accounts Dream runs for.
	Accounts int `json:"accounts"`
	// Known is false while Dream has made too little lately to tell.
	Known bool `json:"known"`
	// Upkeep is whether the hours meet Upkeep's, whose work goes first.
	Upkeep bool `json:"upkeep"`
}

// estimateDays is how far back estimate reads what a run takes, and estimateAfter how many runs of
// a kind it needs.
const (
	estimateDays  = 14
	estimateAfter = 5
)

// estimate works out what fits in the hours from how long Dream's own runs took lately, up to each
// account's daily limits. Images run one on each of Radiance's cards and a video on all of them;
// Dream makes both kinds in step with their limits, so a short day makes the same share of each.
func (s *service) estimate(ctx context.Context, a store.Account, in estimateQuery) (estimate, error) {
	if a.Role != store.Administrator {
		return estimate{}, plugin.Refuse(http.StatusForbidden, "Administrator access required")
	}
	hours := s.hours
	if in.Window != "" {
		from, to, err := config.Hours("window", in.Window)
		if err != nil {
			return estimate{}, plugin.InputError(err.Error())
		}
		hours.From, hours.To = from, to
	}
	out := estimate{Upkeep: meets(hours, radiance.Window{From: s.Switches.From, To: s.Switches.To})}
	limits, accounts, err := s.dailyLimits(ctx)
	if err != nil {
		return estimate{}, err
	}
	out.Accounts, out.Known = accounts, true
	var work float64
	for kind, limit := range limits {
		// The cloud's work takes none of the cards' time.
		if limit == 0 || !s.runs(ctx, kind, store.ProviderRadiance) {
			continue
		}
		seconds, err := s.runSeconds(ctx, kind)
		if err != nil {
			return estimate{}, err
		}
		if seconds == 0 {
			out.Known = false
			return out, nil
		}
		if kind == "image" {
			seconds /= float64(s.slots(ctx))
		}
		work += float64(limit) * seconds
	}
	share := 1.0
	if work > 0 {
		share = min(1, spanOf(hours).Seconds()/work)
	}
	makes := func(kind string) int {
		if !s.runs(ctx, kind, store.ProviderRadiance) {
			return limits[kind]
		}
		return int(math.Round(share * float64(limits[kind])))
	}
	out.Images, out.Videos = makes("image"), makes("video")
	return out, nil
}

// dailyLimits are how many of each kind Dream may make in a day for the accounts it runs for.
func (s *service) dailyLimits(ctx context.Context) (map[string]int, int, error) {
	limits, accounts := map[string]int{}, 0
	var ids []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT account_id FROM dream_accounts WHERE paused=0")
		if err != nil {
			return err
		}
		ids, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	if err != nil {
		return nil, 0, err
	}
	for _, id := range ids {
		a, err := s.Store.EnabledAccount(ctx, id)
		if errors.Is(err, sql.ErrNoRows) || err == nil && !a.Access.Features["dream"] {
			continue
		}
		if err != nil {
			return nil, 0, err
		}
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			state, err := s.readState(ctx, tx, a)
			if err != nil || state.Paused {
				return err
			}
			accounts++
			for _, kind := range []string{"image", "video"} {
				if !state.makes(s.settings, kind) || !s.runs(ctx, kind, s.home(ctx, state, kind)) {
					continue
				}
				q, err := s.ownAllowance(ctx, tx, id, kind, time.Now())
				if err != nil {
					return err
				}
				limits[kind] += q.Limit
			}
			return nil
		}); err != nil {
			return nil, 0, err
		}
	}
	return limits, accounts, nil
}

// timedRuns picks Dream's own finished runs of a kind since a time, whose length runSeconds and
// modelSeconds average.
const timedRuns = `FROM jobs WHERE origin='dream' AND NOT ` + store.UpgradeJobSQL + ` AND kind=?
	AND provider='radiance' AND status='done' AND updated_at-started_at BETWEEN 1 AND 3599999 AND created_at>=?`

const averageSeconds = `coalesce(avg(updated_at-started_at),0)/1000.0`

func timedSince() int64 { return time.Now().AddDate(0, 0, -estimateDays).UnixMilli() }

// runSeconds is what one of Dream's runs of a kind took on average lately, 0 with too few to tell.
func (s *service) runSeconds(ctx context.Context, kind string) (float64, error) {
	var n int
	var seconds float64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*),"+averageSeconds+" "+timedRuns, kind, timedSince()).Scan(&n, &seconds)
	})
	if n < estimateAfter {
		seconds = 0
	}
	return seconds, err
}

// modelSeconds is the same for each model of a kind, leaving out those with too few runs to tell.
func modelSeconds(ctx context.Context, tx *sql.Tx, kind string) (map[string]float64, error) {
	rows, err := tx.QueryContext(ctx, "SELECT model,"+averageSeconds+" "+timedRuns+" GROUP BY model HAVING count(*)>=?", kind, timedSince(), estimateAfter)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]float64{}
	for rows.Next() {
		var model string
		var seconds float64
		if err := rows.Scan(&model, &seconds); err != nil {
			return nil, err
		}
		out[model] = seconds
	}
	return out, rows.Err()
}

// spanOf is how long a day's hours last.
func spanOf(w radiance.Window) time.Duration {
	if w.From == w.To {
		return 24 * time.Hour
	}
	return (w.To - w.From + 24*time.Hour) % (24 * time.Hour)
}

// meets reports whether two daily windows share any time.
func meets(a, b radiance.Window) bool {
	within := func(at time.Duration, w radiance.Window) bool {
		return (at-w.From+24*time.Hour)%(24*time.Hour) < spanOf(w)
	}
	return within(a.From, b) || within(b.From, a)
}
