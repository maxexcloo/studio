package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type UsageRecord struct {
	Day   string `json:"day"`
	Model string `json:"model"`
	// ModelName is the model as people read it, which the API fills in.
	ModelName string              `json:"modelName"`
	Kind      string              `json:"kind"`
	Provider  provenance.Provider `json:"provider"`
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
	rows, err := s.ReadDB.QueryContext(ctx, `WITH j AS (
	    SELECT id, created_at, model, kind, provider, origin, origin_ref, status, started_at, updated_at
	    FROM jobs WHERE (?=0 OR account_id=?) AND created_at>=?
	  ), m AS (
	    SELECT job_id, count(*) AS outputs, sum(verdict='star') AS starred, sum(verdict<>'neutral') AS marked
	    FROM media WHERE job_id IN (SELECT id FROM j) GROUP BY job_id
	  )
	  SELECT date(j.created_at/1000,'unixepoch'),j.model,j.kind,j.provider,
	    CASE WHEN j.origin='dream' AND j.origin_ref='draft' THEN 'composer' WHEN j.origin='composer' AND j.origin_ref<>'' THEN 'iterate' ELSE j.origin END,
	    sum(j.status='done'),sum(j.status='failed'),coalesce(sum(m.outputs),0),
	    sum(CASE WHEN j.status='done' AND j.updated_at>j.started_at THEN j.updated_at-j.started_at ELSE 0 END),
	    coalesce(sum(m.starred),0),coalesce(sum(m.marked),0)
	  FROM j LEFT JOIN m ON m.job_id=j.id
	  GROUP BY 1,2,3,4,5 ORDER BY 1 DESC,3,4,2,5 LIMIT 5000`, account, account, start)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (UsageRecord, error) {
		var row UsageRecord
		err := rows.Scan(&row.Day, &row.Model, &row.Kind, &row.Provider, &row.Origin, &row.Completed, &row.Failed, &row.Outputs, &row.Milliseconds, &row.Starred, &row.Marked)
		return row, err
	})
}

// recentByAccount totals each account's recent outputs, cloud jobs and GPU time in one query.
func (s *Store) recentByAccount(ctx context.Context, days int) (map[int64]Recent, error) {
	start := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 1-days).UnixMilli()
	rows, err := s.ReadDB.QueryContext(ctx, `WITH j AS (
	    SELECT id, account_id, kind, provider, status, started_at, updated_at
	    FROM jobs WHERE created_at>=?
	  ), m AS (
	    SELECT job_id, count(*) AS outputs FROM media WHERE job_id IN (SELECT id FROM j) GROUP BY job_id
	  )
	  SELECT j.account_id, j.kind, j.provider,
	    sum(j.status='done'), coalesce(sum(m.outputs),0),
	    sum(CASE WHEN j.status='done' AND j.updated_at>j.started_at THEN j.updated_at-j.started_at ELSE 0 END)
	  FROM j LEFT JOIN m ON m.job_id=j.id
	  GROUP BY 1,2,3`, start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]Recent{}
	for rows.Next() {
		var account, completed, outputs, ms int64
		var kind string
		var provider provenance.Provider
		if err := rows.Scan(&account, &kind, &provider, &completed, &outputs, &ms); err != nil {
			return nil, err
		}
		r := out[account]
		switch kind {
		case "image":
			r.Images += outputs
		case "video":
			r.Videos += outputs
		}
		if provider == provenance.ProviderCloud {
			r.CloudJobs += completed
		} else {
			r.GPUMilliseconds += ms
		}
		out[account] = r
	}
	return out, rows.Err()
}

// Proven is the models of a kind any account's job finished on in the last 30 days.
func (s *Store) Proven(ctx context.Context, kind string) (map[string]bool, error) {
	since := time.Now().AddDate(0, 0, -30).UnixMilli()
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT DISTINCT model FROM jobs WHERE status='done' AND kind=? AND updated_at>=?`, kind, since)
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
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT updated_at-started_at,request FROM jobs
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

// AccountStats is what an account has made, at a glance.
type AccountStats struct {
	Audio  int64 `json:"audio"`
	Images int64 `json:"images"`
	Videos int64 `json:"videos"`
	// Megapixels totals the images' sizes and Milliseconds the time providers spent on finished jobs.
	Megapixels   float64 `json:"megapixels"`
	Milliseconds int64   `json:"milliseconds"`
	Upscales     int64   `json:"upscales"`
	// The days are dates (2006-01-02) in the asker's time zone; a streak is days in a row with a
	// result, the current one ending today or yesterday.
	ActiveDays     int    `json:"activeDays"`
	BusiestDay     string `json:"busiestDay,omitempty"`
	BusiestOutputs int64  `json:"busiestOutputs"`
	FirstDay       string `json:"firstDay,omitempty"`
	LongestStreak  int    `json:"longestStreak"`
	Streak         int    `json:"streak"`
	// Model made the most results; ModelName is it as people read it, which the API fills in.
	Model     string `json:"model,omitempty"`
	ModelName string `json:"modelName,omitempty"`
}

// Stats totals what the account's jobs made, by days in zone.
func (s *Store) Stats(ctx context.Context, account int64, zone *time.Location) (AccountStats, error) {
	var out AccountStats
	err := s.ReadDB.QueryRowContext(ctx, `SELECT coalesce(sum(kind='upscale'),0),
	  coalesce(sum(CASE WHEN updated_at>started_at THEN updated_at-started_at ELSE 0 END),0)
	  FROM jobs WHERE account_id=? AND status='done'`, account).Scan(&out.Upscales, &out.Milliseconds)
	if err != nil {
		return out, err
	}
	err = s.ReadDB.QueryRowContext(ctx, `SELECT j.model FROM media m JOIN jobs j ON j.id=m.job_id
	  WHERE j.account_id=? GROUP BY j.model ORDER BY count(*) DESC,j.model LIMIT 1`, account).Scan(&out.Model)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	var first, end sql.NullInt64
	err = s.ReadDB.QueryRowContext(ctx, `SELECT min(m.created_at),max(m.created_at) FROM media m JOIN jobs j ON j.id=m.job_id
	  WHERE j.account_id=? AND m.created_at>0`, account).Scan(&first, &end)
	if err != nil {
		return out, err
	}
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT date((m.created_at+`+listing.ZoneOffset(zone, "m.created_at", first, end)+`)/1000,'unixepoch'),
	  sum(m.kind='audio'),sum(m.kind='image'),sum(m.kind='video'),
	  sum(CASE WHEN m.kind='image' THEN coalesce(m.width*m.height,0) ELSE 0 END)
	  FROM media m JOIN jobs j ON j.id=m.job_id WHERE j.account_id=? GROUP BY 1 ORDER BY 1`, account)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	var last time.Time
	run := 0
	for rows.Next() {
		var day string
		var audio, images, videos, pixels int64
		if err := rows.Scan(&day, &audio, &images, &videos, &pixels); err != nil {
			return out, err
		}
		date, err := time.Parse(time.DateOnly, day)
		if err != nil {
			return out, err
		}
		if out.ActiveDays == 0 {
			out.FirstDay = day
		}
		out.ActiveDays++
		out.Audio, out.Images, out.Videos = out.Audio+audio, out.Images+images, out.Videos+videos
		out.Megapixels += float64(pixels) / 1e6
		if n := audio + images + videos; n > out.BusiestOutputs {
			out.BusiestDay, out.BusiestOutputs = day, n
		}
		if date.Sub(last) == 24*time.Hour {
			run++
		} else {
			run = 1
		}
		out.LongestStreak, last = max(out.LongestStreak, run), date
	}
	now := time.Now().In(zone)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	if today.Sub(last) <= 24*time.Hour {
		out.Streak = run
	}
	return out, rows.Err()
}
