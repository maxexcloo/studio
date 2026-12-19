package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

// Suite is a benchmark Studio keeps results of: BetterBench measures speed, QualityBench answers.
type Suite string

const (
	SuiteBetterBench  Suite = "betterbench"
	SuiteQualityBench Suite = "qualitybench"
)

// Benchmark is one benchmark run's result for a model.
type Benchmark struct {
	ID       int64    `json:"id"`
	Suite    Suite    `json:"suite"`
	Model    string   `json:"model"`
	Provider Provider `json:"provider"`
	// Version is the benchmark tool's.
	Version string `json:"version,omitempty"`
	// Reasoning is on or off where the run set it.
	Reasoning string `json:"reasoning,omitempty"`
	// Score is QualityBench's overall accuracy in percent, and Tasks each task's by its label.
	Score   *float64           `json:"score,omitempty"`
	Tasks   map[string]float64 `json:"tasks,omitempty"`
	Metrics BenchmarkMetrics   `json:"metrics"`
	RanAt   int64              `json:"ranAt"`
}

// BenchmarkMetrics are BetterBench's speeds, rates in tokens a second.
type BenchmarkMetrics struct {
	DecodeMedian  *float64 `json:"decodeMedian,omitempty"`
	DecodeAverage *float64 `json:"decodeAverage,omitempty"`
	DecodeP01     *float64 `json:"decodeP01,omitempty"`
	DecodeP99     *float64 `json:"decodeP99,omitempty"`
	Prefill       *float64 `json:"prefill,omitempty"`
	TTFTMs        *float64 `json:"ttftMs,omitempty"`
}

// BenchmarkDetails is a result with the tool's own results file.
type BenchmarkDetails struct {
	Benchmark
	Details json.RawMessage `json:"details,omitempty"`
}

const benchmarkColumns = "id,suite,model,provider,version,reasoning,score,metrics,tasks,ran_at"

// AddBenchmark records a result, run now unless RanAt says when.
func (s *Store) AddBenchmark(ctx context.Context, b BenchmarkDetails) (Benchmark, error) {
	if b.RanAt == 0 {
		b.RanAt = time.Now().UnixMilli()
	}
	metrics, err := json.Marshal(b.Metrics)
	if err != nil {
		return b.Benchmark, err
	}
	tasks, err := json.Marshal(b.Tasks)
	if err != nil {
		return b.Benchmark, err
	}
	err = s.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO benchmarks(suite,model,provider,version,reasoning,score,metrics,tasks,details,ran_at)
			VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`, b.Suite, b.Model, b.Provider, b.Version, b.Reasoning, b.Score,
			string(metrics), string(tasks), string(b.Details), b.RanAt).Scan(&b.ID)
	})
	return b.Benchmark, err
}

// Benchmarks lists results newest first, at most 500, narrowed to a suite or model unless blank.
func (s *Store) Benchmarks(ctx context.Context, suite Suite, model string) ([]Benchmark, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT "+benchmarkColumns+` FROM benchmarks
		WHERE (?1='' OR suite=?1) AND (?2='' OR model=?2) ORDER BY ran_at DESC,id DESC LIMIT 500`, suite, model)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (Benchmark, error) { return scanBenchmark(rows) })
}

// Benchmark reads one result with the tool's own results file.
func (s *Store) Benchmark(ctx context.Context, id int64) (BenchmarkDetails, error) {
	var details string
	b, err := scanBenchmark(s.read.QueryRowContext(ctx, "SELECT "+benchmarkColumns+",details FROM benchmarks WHERE id=?", id), &details)
	return BenchmarkDetails{Benchmark: b, Details: json.RawMessage(details)}, err
}

func scanBenchmark(row interface{ Scan(...any) error }, more ...any) (Benchmark, error) {
	var b Benchmark
	var metrics, tasks string
	if err := row.Scan(append([]any{&b.ID, &b.Suite, &b.Model, &b.Provider, &b.Version, &b.Reasoning, &b.Score, &metrics, &tasks, &b.RanAt}, more...)...); err != nil {
		return b, err
	}
	if err := json.Unmarshal([]byte(metrics), &b.Metrics); err != nil {
		return b, err
	}
	return b, json.Unmarshal([]byte(tasks), &b.Tasks)
}

func (s *Store) DeleteBenchmark(ctx context.Context, id int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "DELETE FROM benchmarks WHERE id=? RETURNING id", id).Scan(&id)
	})
}
