package core

import (
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

// estimateDays is how far back estimate reads what a run takes, and EstimateAfter how many runs of
// a kind it needs.
const (
	estimateDays  = 14
	EstimateAfter = 5
)

// timedRuns picks Dream's own finished runs of a kind since a time, whose length RunSeconds and
// ModelSeconds average.
const timedRuns = `FROM jobs WHERE origin='dream' AND NOT ` + provenance.UpgradeJobSQL + ` AND kind=?
	AND provider='radiance' AND status='done' AND updated_at-started_at BETWEEN 1 AND 3599999 AND created_at>=?`

const averageSeconds = `coalesce(avg(updated_at-started_at),0)/1000.0`

func timedSince() int64 { return time.Now().AddDate(0, 0, -estimateDays).UnixMilli() }

// RunSeconds is what one of Dream's runs of a kind took on average lately, 0 with too few to tell.
func (s *Service) RunSeconds(ctx context.Context, kind string) (float64, error) {
	var n int
	var seconds float64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*),"+averageSeconds+" "+timedRuns, kind, timedSince()).Scan(&n, &seconds)
	})
	if n < EstimateAfter {
		seconds = 0
	}
	return seconds, err
}

// ModelSeconds is the same for each model of a kind, leaving out those with too few runs to tell.
func ModelSeconds(ctx context.Context, tx *sql.Tx, kind string) (map[string]float64, error) {
	rows, err := tx.QueryContext(ctx, "SELECT model,"+averageSeconds+" "+timedRuns+" GROUP BY model HAVING count(*)>=?", kind, timedSince(), EstimateAfter)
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
