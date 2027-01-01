package statistics

import (
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
)

// runHistory is how many ended runs are kept.
const runHistory = 50

// BenchmarkRun is a benchmark run asked for, with who asked for it, how it went and, for a media
// test, what it measured.
type BenchmarkRun struct {
	ID        int64  `json:"id"`
	Suite     Suite  `json:"suite"`
	Model     string `json:"model"`
	Quick     bool   `json:"quick"`
	Requester string `json:"requester"`
	// Status is queued, running, done, failed or stopped.
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
	// Restarted is a run that began again, as Studio stopped under it.
	Restarted bool  `json:"restarted,omitempty"`
	At        int64 `json:"at"`
	Measured
	// Starts is how often the run began.
	Starts int `json:"-"`
}

// Measured is what a media test measured: the model's load where the test caused one, the run
// after it and the size of what it made.
type Measured struct {
	LoadSeconds float64 `json:"loadSeconds,omitempty"`
	Seconds     float64 `json:"seconds,omitempty"`
	Bytes       int64   `json:"bytes,omitempty"`
}

const runColumns = "id,suite,model,quick,requester,status,error,starts,asked_at,load_seconds,seconds,bytes"

func scanRun(row interface{ Scan(...any) error }) (BenchmarkRun, error) {
	var r BenchmarkRun
	err := row.Scan(&r.ID, &r.Suite, &r.Model, &r.Quick, &r.Requester, &r.Status, &r.Error, &r.Starts, &r.At, &r.LoadSeconds, &r.Seconds, &r.Bytes)
	r.Restarted = r.Starts > 1
	return r, err
}

// QueueBenchmarkRun puts a run behind those waiting.
func (s *Store) QueueBenchmarkRun(ctx context.Context, r BenchmarkRun) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO benchmark_runs(suite,model,quick,requester,asked_at) VALUES (?,?,?,?,?)",
			r.Suite, r.Model, r.Quick, r.Requester, time.Now().UnixMilli())
		return err
	})
}

// StartBenchmarkRun marks the first run that hasn't ended as running and returns it, or
// sql.ErrNoRows. One already running is one that Studio stopped under, as only one runs at a time.
func (s *Store) StartBenchmarkRun(ctx context.Context) (BenchmarkRun, error) {
	var r BenchmarkRun
	err := s.db.Write(ctx, func(tx *sql.Tx) (err error) {
		r, err = scanRun(tx.QueryRowContext(ctx, `UPDATE benchmark_runs SET status='running',starts=starts+1
			WHERE id=(SELECT min(id) FROM benchmark_runs WHERE status IN ('queued','running')) RETURNING `+runColumns))
		return err
	})
	return r, err
}

// EndBenchmarkRun records how a run went, unless a person stopped it first.
func (s *Store) EndBenchmarkRun(ctx context.Context, r BenchmarkRun) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE benchmark_runs SET status=?,error=?,load_seconds=?,seconds=?,bytes=? WHERE id=? AND status='running'",
			r.Status, r.Error, r.LoadSeconds, r.Seconds, r.Bytes, r.ID); err != nil {
			return err
		}
		return trimRuns(ctx, tx)
	})
}

// StopBenchmarkRuns ends every run waiting or running.
func (s *Store) StopBenchmarkRuns(ctx context.Context) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE benchmark_runs SET status='stopped' WHERE status IN ('queued','running')"); err != nil {
			return err
		}
		return trimRuns(ctx, tx)
	})
}

// BenchmarkRuns lists the runs waiting and running and the last that ended, newest first.
func (s *Store) BenchmarkRuns(ctx context.Context) ([]BenchmarkRun, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT "+runColumns+" FROM benchmark_runs ORDER BY id DESC")
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (BenchmarkRun, error) { return scanRun(rows) })
}

func trimRuns(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM benchmark_runs WHERE id IN (SELECT id FROM benchmark_runs
		WHERE status NOT IN ('queued','running') ORDER BY id DESC LIMIT -1 OFFSET ?)`, runHistory)
	return err
}
