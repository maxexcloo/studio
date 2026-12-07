package store

import (
	"context"
	"encoding/json"
	"math"
	"strconv"
	"time"
)

type UsageRecord struct {
	Day       string `json:"day"`
	Model     string `json:"model"`
	Kind      string `json:"kind"`
	Completed int64  `json:"completed"`
	Failed    int64  `json:"failed"`
	Outputs   int64  `json:"outputs"`
	// Milliseconds is the time providers spent on the finished jobs.
	Milliseconds int64 `json:"milliseconds"`
	// Liked and Rated count the outputs liked and those liked or disliked.
	Liked int64 `json:"liked"`
	Rated int64 `json:"rated"`
}

type JobTiming struct {
	Milliseconds int64
	Request      json.RawMessage
}

func (s *Store) Usage(ctx context.Context, account int64, days int) ([]UsageRecord, error) {
	start := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 1-days).UnixMilli()
	rows, err := s.read.QueryContext(ctx, `SELECT date(created_at/1000,'unixepoch'),model,kind,
	  sum(status='done'),sum(status='failed'),sum(json_array_length(result_ids)),
	  sum(CASE WHEN status='done' AND updated_at>started_at THEN updated_at-started_at ELSE 0 END),
	  sum((SELECT count(*) FROM json_each(result_ids) r JOIN media m ON m.id=r.value WHERE m.verdict='like')),
	  sum((SELECT count(*) FROM json_each(result_ids) r JOIN media m ON m.id=r.value WHERE m.verdict<>'neutral'))
	  FROM jobs WHERE account_id=? AND created_at>=?
	  GROUP BY 1,2,3 ORDER BY 1 DESC,3,2 LIMIT 5000`, account, start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []UsageRecord{}
	for rows.Next() {
		var row UsageRecord
		if err := rows.Scan(&row.Day, &row.Model, &row.Kind, &row.Completed, &row.Failed, &row.Outputs, &row.Milliseconds, &row.Liked, &row.Rated); err != nil {
			return nil, err
		}
		items = append(items, row)
	}
	return items, rows.Err()
}

// RecentTimings returns how long the account's last 20 finished jobs for a model ran, from the
// provider taking each job to its results.
func (s *Store) RecentTimings(ctx context.Context, account int64, kind, model string) ([]JobTiming, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT updated_at-started_at,request FROM jobs
	  WHERE account_id=? AND kind=? AND model=? AND status='done' AND updated_at>started_at
	  ORDER BY created_at DESC LIMIT 20`, account, kind, model)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []JobTiming{}
	for rows.Next() {
		var ms int64
		var request string
		if err := rows.Scan(&ms, &request); err != nil {
			return nil, err
		}
		items = append(items, JobTiming{ms, json.RawMessage(request)})
	}
	return items, rows.Err()
}

// ExpectedSeconds averages recent run times, each scaled by how many more steps and seconds of
// video the request asks for. Results are not scaled: a model makes a batch in parallel lanes,
// and Radiance's card does not say how many.
func ExpectedSeconds(request json.RawMessage, history []JobTiming) (float64, bool) {
	want := workload(request)
	total := 0.0
	for _, past := range history {
		ms := float64(past.Milliseconds)
		had := workload(past.Request)
		for key, value := range want {
			if before, ok := had[key]; ok {
				ms *= value / before
			}
		}
		total += ms
	}
	seconds := math.Round(total/float64(len(history))/100) / 10
	return seconds, len(history) > 0 && !math.IsInf(seconds, 0) && !math.IsNaN(seconds)
}

// workload reads the positive, finite work settings a request names.
func workload(raw json.RawMessage) map[string]float64 {
	var request map[string]json.RawMessage
	_ = json.Unmarshal(raw, &request)
	work := map[string]float64{}
	for _, key := range []string{"num_inference_steps", "seconds", "duration"} {
		var value float64
		if json.Unmarshal(request[key], &value) != nil {
			var text string
			_ = json.Unmarshal(request[key], &text)
			value, _ = strconv.ParseFloat(text, 64)
		}
		if value > 0 && !math.IsInf(value, 0) {
			work[key] = value
		}
	}
	return work
}
