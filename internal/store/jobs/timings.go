package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type JobTiming struct {
	Milliseconds int64
	Request      json.RawMessage
}

// Proven is the models of a kind any account's job finished on in the last 30 days.
func (s *Store) Proven(ctx context.Context, kind string) (map[string]bool, error) {
	since := time.Now().AddDate(0, 0, -30).UnixMilli()
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT DISTINCT model FROM jobs WHERE status='done' AND kind=? AND updated_at>=?`, kind, since)
	if err != nil {
		return nil, err
	}
	models, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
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
func (s *Store) RecentTimings(ctx context.Context, account int64, kind string, provider provenance.Provider, model string) ([]JobTiming, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT updated_at-started_at,request FROM jobs
	  WHERE account_id=? AND kind=? AND provider=? AND model=? AND status='done' AND updated_at>started_at
	  ORDER BY created_at DESC LIMIT 20`, account, kind, provider, model)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (JobTiming, error) {
		var ms int64
		var request string
		err := rows.Scan(&ms, &request)
		return JobTiming{ms, json.RawMessage(request)}, err
	})
}

// ExpectedSeconds averages recent run times, each scaled by how many more steps, pixels and seconds
// of video the request asks for. Results are not scaled: a model makes a batch in parallel lanes,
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

// Ahead lists the local work a new job of the account's own waits behind: what is running, then its
// waiting work in the order it starts. Cloud work runs beside the rest, and Dream's waiting work
// starts after a person's.
func (s *Store) Ahead(ctx context.Context, account int64) ([]Job, error) {
	return s.unlined(ctx, jobsColumns, `WHERE account_id=? AND provider IS NOT ?
		AND (status='running' OR status='queued' AND origin IS NOT 'dream') ORDER BY status='queued',`+
		jobLine, account, provenance.ProviderCloud)
}

// ExpectedTotal totals the expected run time of the jobs whose time is known, and reports whether
// every job's is.
func (s *Store) ExpectedTotal(ctx context.Context, account int64, jobs []Job) (float64, bool, error) {
	history := map[[3]string][]JobTiming{}
	total, known := 0.0, true
	for _, job := range jobs {
		key := [3]string{job.Kind, string(job.Provider), job.Model}
		if _, ok := history[key]; !ok {
			timings, err := s.RecentTimings(ctx, account, job.Kind, job.Provider, job.Model)
			if err != nil {
				return 0, false, err
			}
			history[key] = timings
		}
		seconds, ok := ExpectedSeconds(job.Request, history[key])
		if ok {
			total += seconds
		}
		known = known && ok
	}
	return total, known, nil
}

// workload reads the positive, finite work settings a request names, its size as pixels.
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
	var size string
	_ = json.Unmarshal(request["size"], &size)
	var width, height int
	if _, _ = fmt.Sscanf(size, "%dx%d", &width, &height); width > 0 && height > 0 {
		work["pixels"] = float64(width * height)
	}
	return work
}
