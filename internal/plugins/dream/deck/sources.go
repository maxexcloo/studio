package deck

import (
	"cmp"
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// sourceDays is how far back SourceRates reads unless asked.
const sourceDays = 30

// SourceRatesQuery bounds when the cards were written, from since up to until, each a day or an RFC 3339 time.
type SourceRatesQuery struct {
	Since string `json:"-" query:"since"`
	Until string `json:"-" query:"until"`
}

// SourceRates is how each source of the account's cards is received, exploring apart from what it
// learnt, so a change to what Dream makes can be judged by the cards written before and after it.
func (s *Service) SourceRates(ctx context.Context, a accounts.Account, in SourceRatesQuery) (wire.SourceRates, error) {
	now := time.Now()
	moment := func(text string, fallback time.Time) (time.Time, error) {
		if text == "" {
			return fallback, nil
		}
		if at, err := time.Parse(time.RFC3339, text); err == nil {
			return at, nil
		}
		return time.ParseInLocation(time.DateOnly, text, time.Local)
	}
	until, wrong := moment(in.Until, now)
	since, bad := moment(in.Since, until.AddDate(0, 0, -sourceDays))
	if cmp.Or(wrong, bad) != nil || !since.Before(until) {
		return wire.SourceRates{}, plugin.ToolError{Message: "Give since and until as days or times, since first"}
	}
	out := wire.SourceRates{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT c.kind,c.source,count(DISTINCT c.id),sum(m.choice='like'),sum(m.choice='keep'),
			sum(m.choice='pass' AND c.decided_by!='dream'),sum(m.choice='pass' AND c.decided_by='dream')
			FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
			WHERE c.account_id=? AND c.status='decided' AND c.created_at>=? AND c.created_at<? GROUP BY c.kind,c.source ORDER BY c.kind,c.source`,
			a.ID, since.UnixMilli(), until.UnixMilli())
		if err != nil {
			return err
		}
		out.Sources, err = database.Collect(rows, func(rows *sql.Rows) (r wire.SourceRate, err error) {
			return r, rows.Scan(&r.Kind, &r.Source, &r.Cards, &r.Liked, &r.Accepted, &r.Disliked, &r.SetAside)
		})
		return err
	})
	return out, err
}
