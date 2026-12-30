package deck

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type EstimateQuery struct {
	// Window is the hours to estimate for, those saved when it is empty.
	Window string `json:"-" query:"window"`
}

// Estimate works out what fits in the hours from how long Dream's own runs took lately, up to each
// account's daily limits. Images run one on each of Radiance's cards and a video on all of them;
// Dream makes both kinds in step with their limits, so a short day makes the same share of each.
func (s *Service) Estimate(ctx context.Context, a accounts.Account, in EstimateQuery) (wire.Estimate, error) {
	if a.Role != accounts.Administrator {
		return wire.Estimate{}, plugin.Refuse(http.StatusForbidden, "Administrator access required")
	}
	hours := s.Hours
	if in.Window != "" {
		from, to, err := config.Hours("window", in.Window)
		if err != nil {
			return wire.Estimate{}, plugin.InputError(err.Error())
		}
		hours.From, hours.To = from, to
	}
	out := wire.Estimate{Upkeep: meets(hours, radiance.Window{From: s.Switches.From, To: s.Switches.To})}
	limits, accounts, err := s.dailyLimits(ctx)
	if err != nil {
		return wire.Estimate{}, err
	}
	out.Accounts, out.Known = accounts, true
	var work float64
	for kind, limit := range limits {
		// The cloud's work takes none of the cards' time.
		if limit == 0 || !s.Runs(ctx, kind, provenance.ProviderRadiance) {
			continue
		}
		seconds, err := s.RunSeconds(ctx, kind)
		if err != nil {
			return wire.Estimate{}, err
		}
		if seconds == 0 {
			out.Known = false
			return out, nil
		}
		if kind == "image" {
			seconds /= float64(s.Slots(ctx))
		}
		work += float64(limit) * seconds
	}
	share := 1.0
	if work > 0 {
		share = min(1, spanOf(hours).Seconds()/work)
	}
	makes := func(kind string) int {
		if !s.Runs(ctx, kind, provenance.ProviderRadiance) {
			return limits[kind]
		}
		return int(math.Round(share * float64(limits[kind])))
	}
	out.Images, out.Videos = makes("image"), makes("video")
	return out, nil
}

// dailyLimits are how many of each kind Dream may make in a day for the accounts it runs for.
func (s *Service) dailyLimits(ctx context.Context) (map[string]int, int, error) {
	limits, accounts := map[string]int{}, 0
	var ids []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT account_id FROM dream_accounts WHERE paused=0")
		if err != nil {
			return err
		}
		ids, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	if err != nil {
		return nil, 0, err
	}
	for _, id := range ids {
		a, err := s.Store.Accounts.EnabledAccount(ctx, id)
		if errors.Is(err, sql.ErrNoRows) || err == nil && !a.Access.Features["dream"] {
			continue
		}
		if err != nil {
			return nil, 0, err
		}
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			state, err := s.ReadState(ctx, tx, a)
			if err != nil || state.Paused {
				return err
			}
			accounts++
			for _, kind := range []string{"image", "video"} {
				if !state.Makes(s.Settings, kind) || !s.Runs(ctx, kind, s.Home(ctx, state, kind)) {
					continue
				}
				q, err := s.OwnAllowance(ctx, tx, id, kind, time.Now())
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
