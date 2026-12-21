package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"strconv"
	"time"
)

type UsageRecord struct {
	Day      string   `json:"day"`
	Model    string   `json:"model"`
	Kind     string   `json:"kind"`
	Provider Provider `json:"provider"`
	// Origin is what asked for the runs, as on Job, with Iterate's steps apart from the composer's
	// as "iterate".
	Origin    string `json:"origin"`
	Completed int64  `json:"completed"`
	Failed    int64  `json:"failed"`
	Outputs   int64  `json:"outputs"`
	// Milliseconds is the time providers spent on the finished jobs.
	Milliseconds int64 `json:"milliseconds"`
	// Starred and Marked count the outputs starred and those starred or hidden.
	Starred int64 `json:"starred"`
	Marked  int64 `json:"marked"`
}

type JobTiming struct {
	Milliseconds int64
	Request      json.RawMessage
}

// Usage reads an account's runs, or every account's when account is 0.
func (s *Store) Usage(ctx context.Context, account int64, days int) ([]UsageRecord, error) {
	start := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 1-days).UnixMilli()
	rows, err := s.read.QueryContext(ctx, `SELECT date(created_at/1000,'unixepoch'),model,kind,provider,
	  CASE WHEN origin='composer' AND origin_ref<>'' THEN 'iterate' ELSE origin END,
	  sum(status='done'),sum(status='failed'),sum((SELECT count(*) FROM media WHERE job_id = jobs.id)),
	  sum(CASE WHEN status='done' AND updated_at>started_at THEN updated_at-started_at ELSE 0 END),
	  sum((SELECT count(*) FROM media WHERE job_id = jobs.id AND verdict='star')),
	  sum((SELECT count(*) FROM media WHERE job_id = jobs.id AND verdict<>'neutral'))
	  FROM jobs WHERE (?=0 OR account_id=?) AND created_at>=?
	  GROUP BY 1,2,3,4,5 ORDER BY 1 DESC,3,4,2,5 LIMIT 5000`, account, account, start)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (UsageRecord, error) {
		var row UsageRecord
		err := rows.Scan(&row.Day, &row.Model, &row.Kind, &row.Provider, &row.Origin, &row.Completed, &row.Failed, &row.Outputs, &row.Milliseconds, &row.Starred, &row.Marked)
		return row, err
	})
}

// Proven is the models of a kind any account's job finished on in the last 30 days.
func (s *Store) Proven(ctx context.Context, kind string) (map[string]bool, error) {
	since := time.Now().AddDate(0, 0, -30).UnixMilli()
	rows, err := s.read.QueryContext(ctx, `SELECT DISTINCT model FROM jobs WHERE status='done' AND kind=? AND updated_at>=?`, kind, since)
	if err != nil {
		return nil, err
	}
	models, err := Collect(rows, func(rows *sql.Rows) (string, error) {
		var model string
		return model, rows.Scan(&model)
	})
	proven := map[string]bool{}
	for _, m := range models {
		proven[m] = true
	}
	return proven, err
}

// RecentTimings returns how long the account's last 20 finished jobs for a model ran, from the
// provider taking each job to its results.
func (s *Store) RecentTimings(ctx context.Context, account int64, kind string, provider Provider, model string) ([]JobTiming, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT updated_at-started_at,request FROM jobs
	  WHERE account_id=? AND kind=? AND provider=? AND model=? AND status='done' AND updated_at>started_at
	  ORDER BY created_at DESC LIMIT 20`, account, kind, provider, model)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (JobTiming, error) {
		var ms int64
		var request string
		err := rows.Scan(&ms, &request)
		return JobTiming{ms, json.RawMessage(request)}, err
	})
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
