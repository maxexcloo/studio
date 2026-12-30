package statistics

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Suite is a benchmark Studio keeps results of: BetterBench measures speed, microBenchmark and
// QualityBench answers and MediaBench media models' speed, memory and judged quality. Media is Studio's own quick test of
// an image or video model, whose output and figures it doesn't keep.
type Suite string

const (
	SuiteBetterBench    Suite = "betterbench"
	SuiteMicroBenchmark Suite = "microbenchmark"
	SuiteQualityBench   Suite = "qualitybench"
	SuiteMediaBench     Suite = "mediabench"
	SuiteMedia          Suite = "media"
)

// Choices lists every Suite.
func (Suite) Choices() []Suite {
	return []Suite{SuiteBetterBench, SuiteMicroBenchmark, SuiteQualityBench, SuiteMediaBench, SuiteMedia}
}

// Media reports whether a suite is one of Studio's own runs of an image or video model.
func (s Suite) Media() bool { return s == SuiteMedia || s == SuiteMediaBench }

// Benchmark is one benchmark run's result for a model.
type Benchmark struct {
	ID    int64  `json:"id"`
	Suite Suite  `json:"suite"`
	Model string `json:"model"`
	// ModelName is the model as people read it, which the API fills in.
	ModelName string              `json:"modelName"`
	Provider  provenance.Provider `json:"provider"`
	// Version is the benchmark tool's.
	Version string `json:"version,omitempty"`
	// Reasoning is on or off where the run set it.
	Reasoning string `json:"reasoning,omitempty"`
	// Setup is what a MediaBench result was measured on, such as "2 cards" or "Text to video".
	Setup string `json:"setup,omitempty"`
	// Score is microBenchmark's or QualityBench's overall accuracy in percent or MediaBench's judged
	// quality out of 10, and Tasks each area's, task's or criterion's by its label.
	Score   *float64           `json:"score,omitempty"`
	Tasks   map[string]float64 `json:"tasks,omitempty"`
	Metrics BenchmarkMetrics   `json:"metrics"`
	RanAt   int64              `json:"ranAt"`
}

// BenchmarkMetrics are BetterBench's speeds, rates in tokens a second, microBenchmark's output
// length and MediaBench's times and memory.
type BenchmarkMetrics struct {
	DecodeMedian  *float64 `json:"decodeMedian,omitempty"`
	DecodeAverage *float64 `json:"decodeAverage,omitempty"`
	DecodeP01     *float64 `json:"decodeP01,omitempty"`
	DecodeP99     *float64 `json:"decodeP99,omitempty"`
	Prefill       *float64 `json:"prefill,omitempty"`
	TTFTMs        *float64 `json:"ttftMs,omitempty"`
	// OutputTokens is the mean length of an answer, reasoning included, and Efficiency the score
	// weighed against it.
	OutputTokens *float64 `json:"outputTokens,omitempty"`
	Efficiency   *float64 `json:"efficiency,omitempty"`
	// Seconds is a warm run's time for one output, and PerSecond that over the output's length
	// for video and audio.
	Seconds     *float64 `json:"seconds,omitempty"`
	PerSecond   *float64 `json:"perSecond,omitempty"`
	LoadSeconds *float64 `json:"loadSeconds,omitempty"`
	// VRAMGiB is per card; HostGiB is pinned host memory.
	VRAMGiB *float64 `json:"vramGib,omitempty"`
	HostGiB *float64 `json:"hostGib,omitempty"`
}

// BenchmarkDetails is a result with the tool's own results file.
type BenchmarkDetails struct {
	Benchmark
	Details json.RawMessage `json:"details,omitempty"`
}

const benchmarkColumns = "id,suite,model,provider,version,reasoning,setup,score,metrics,tasks,ran_at"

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
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO benchmarks(suite,model,provider,version,reasoning,setup,score,metrics,tasks,details,ran_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, b.Suite, b.Model, b.Provider, b.Version, b.Reasoning, b.Setup, b.Score,
			string(metrics), string(tasks), string(b.Details), b.RanAt).Scan(&b.ID)
	})
	return b.Benchmark, err
}

// Benchmarks lists results newest first, at most 500, narrowed to a suite or model unless blank.
func (s *Store) Benchmarks(ctx context.Context, suite Suite, model string) ([]Benchmark, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT "+benchmarkColumns+` FROM benchmarks
		WHERE (?1='' OR suite=?1) AND (?2='' OR model=?2) ORDER BY ran_at DESC,id DESC LIMIT 500`, suite, model)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Benchmark, error) { return scanBenchmark(rows) })
}

// BenchmarkByID returns one benchmark result with its stored raw tool details, or sql.ErrNoRows.
func (s *Store) BenchmarkByID(ctx context.Context, id int64) (BenchmarkDetails, error) {
	var details string
	b, err := scanBenchmark(s.db.ReadDB.QueryRowContext(ctx, "SELECT "+benchmarkColumns+",details FROM benchmarks WHERE id=?", id), &details)
	if err != nil {
		return BenchmarkDetails{}, err
	}
	out := BenchmarkDetails{Benchmark: b}
	if trimmed := strings.TrimSpace(details); trimmed != "" && json.Valid([]byte(trimmed)) {
		out.Details = json.RawMessage(trimmed)
	}
	return out, nil
}

func scanBenchmark(row interface{ Scan(...any) error }, more ...any) (Benchmark, error) {
	var b Benchmark
	var metrics, tasks string
	if err := row.Scan(append([]any{&b.ID, &b.Suite, &b.Model, &b.Provider, &b.Version, &b.Reasoning, &b.Setup, &b.Score, &metrics, &tasks, &b.RanAt}, more...)...); err != nil {
		return b, err
	}
	if err := json.Unmarshal([]byte(metrics), &b.Metrics); err != nil {
		return b, err
	}
	return b, json.Unmarshal([]byte(tasks), &b.Tasks)
}

func (s *Store) DeleteBenchmark(ctx context.Context, id int64) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "DELETE FROM benchmarks WHERE id=? RETURNING id", id).Scan(&id)
	})
}
