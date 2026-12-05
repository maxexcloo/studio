package store

import (
	"context"
	"time"
)

type UsageRecord struct {
	Day       string `json:"day"`
	Model     string `json:"model"`
	Kind      string `json:"kind"`
	Completed int64  `json:"completed"`
	Failed    int64  `json:"failed"`
	Outputs   int64  `json:"outputs"`
}

type ModelTiming struct {
	Completed    int64 `json:"completed"`
	Milliseconds int64 `json:"milliseconds"`
}

func (s *Store) Usage(ctx context.Context, account int64, days int) ([]UsageRecord, error) {
	start := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 1-days).UnixMilli()
	rows, err := s.read.QueryContext(ctx, `SELECT date(created_at/1000,'unixepoch'),model,kind,
	  sum(status='done'),sum(status='failed'),sum(json_array_length(result_ids))
	  FROM jobs WHERE account_id=? AND created_at>=?
	  GROUP BY 1,2,3 ORDER BY 1 DESC,3,2 LIMIT 5000`, account, start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []UsageRecord{}
	for rows.Next() {
		var row UsageRecord
		if err := rows.Scan(&row.Day, &row.Model, &row.Kind, &row.Completed, &row.Failed, &row.Outputs); err != nil {
			return nil, err
		}
		items = append(items, row)
	}
	return items, rows.Err()
}

func (s *Store) Timing(ctx context.Context, account int64, kind, model string) (ModelTiming, error) {
	var result ModelTiming
	err := s.read.QueryRowContext(ctx, `SELECT count(*),coalesce(cast(avg(ms) AS INTEGER),0)
	  FROM (SELECT updated_at-created_at AS ms FROM jobs WHERE account_id=? AND kind=? AND model=? AND status='done'
	        ORDER BY created_at DESC LIMIT 20)`, account, kind, model).Scan(&result.Completed, &result.Milliseconds)
	return result, err
}
