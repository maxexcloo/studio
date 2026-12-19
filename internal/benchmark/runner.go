package benchmark

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

var (
	ErrNotInstalled = errors.New("this benchmark isn't installed where Studio runs")
	ErrRunning      = errors.New("a benchmark is already running")
)

// Runner runs one benchmark at a time against Radiance with the tools' own commands.
type Runner struct {
	db *store.Store
	// ctx ends a run when Studio stops.
	ctx      context.Context
	endpoint string
	key      string
	commands map[store.Suite]string

	wg     sync.WaitGroup
	mu     sync.Mutex
	status Status
	cancel context.CancelFunc
}

// Status is what the runner offers and is doing.
type Status struct {
	// Installed lists the suites whose command Studio finds.
	Installed []store.Suite `json:"installed"`
	Running   *Run          `json:"running,omitempty"`
	// Error is why the last run failed.
	Error string `json:"error,omitempty"`
}

// Run is a benchmark run asked for; Quick runs the suite's short form.
type Run struct {
	Suite store.Suite `json:"suite"`
	Model string      `json:"model"`
	Quick bool        `json:"quick"`
}

// NewRunner runs the commands against the Radiance at url; a command may be a name on the PATH.
func NewRunner(ctx context.Context, db *store.Store, url, key string, commands map[store.Suite]string) *Runner {
	return &Runner{ctx: ctx, db: db, endpoint: strings.TrimRight(url, "/") + "/v1", key: key, commands: commands}
}

func (r *Runner) Status() Status {
	status := Status{Installed: []store.Suite{}}
	if r == nil {
		return status
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	status.Running, status.Error = r.status.Running, r.status.Error
	for _, suite := range []store.Suite{store.SuiteBetterBench, store.SuiteQualityBench} {
		if _, err := exec.LookPath(r.commands[suite]); err == nil {
			status.Installed = append(status.Installed, suite)
		}
	}
	return status
}

// Start begins a run, which records its results when it finishes.
func (r *Runner) Start(run Run) error {
	if r == nil {
		return ErrNotInstalled
	}
	command, err := exec.LookPath(r.commands[run.Suite])
	if err != nil {
		return ErrNotInstalled
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.status.Running != nil {
		return ErrRunning
	}
	ctx, cancel := context.WithCancel(r.ctx)
	r.status, r.cancel = Status{Running: &run}, cancel
	r.wg.Go(func() {
		defer cancel()
		err := r.run(ctx, command, run)
		r.mu.Lock()
		defer r.mu.Unlock()
		r.status.Running = nil
		if err != nil && ctx.Err() == nil {
			slog.Warn("benchmark run", "suite", run.Suite, "model", run.Model, "error", err)
			r.status.Error = err.Error()
		}
	})
	return nil
}

// Stop ends the run under way, if any, without a result.
func (r *Runner) Stop() {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.status.Running != nil {
		r.cancel()
	}
}

// Wait returns once no run is under way.
func (r *Runner) Wait() { r.wg.Wait() }

func (r *Runner) run(ctx context.Context, command string, run Run) error {
	dir, err := os.MkdirTemp("", "studio-benchmark-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	out := filepath.Join(dir, "results.json")
	args := []string{"run", "--endpoint", r.endpoint, "--model", run.Model, "--out", out}
	// The tools get Radiance's key and none of Studio's other secrets.
	env := []string{}
	for _, name := range []string{"PATH", "HOME", "TMPDIR", "LANG", "DOCKER_HOST"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	if run.Suite == store.SuiteBetterBench {
		args = append(args, "--no-html", "--no-update-check")
		env = append(env, "BETTERBENCH_API_KEY="+r.key)
	} else {
		args = append(args, "--yes")
		env = append(env, "QUALITYBENCH_API_KEY="+r.key, "QUALITYBENCH_NO_UPDATE_CHECK=1")
	}
	if run.Quick {
		args = append(args, "--quick")
	}
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.Dir, cmd.Env = dir, env
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 5 * time.Second
	output, failed := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// QualityBench exits with an error when one task failed, its results still written.
	raw, err := os.ReadFile(out)
	if err != nil {
		if failed == nil {
			return errors.New("the benchmark wrote no results")
		}
		slog.Warn("benchmark output", "suite", run.Suite, "output", tail(string(output)))
		return fmt.Errorf("the benchmark failed: %w", failed)
	}
	results, known, err := Parse(raw)
	if err == nil && !known {
		err = errors.New("the benchmark wrote results Studio can't read")
	}
	if err != nil {
		return err
	}
	for _, result := range results {
		// A tool may shorten the model's ID; the run knows it.
		result.Model, result.Provider = run.Model, store.ProviderRadiance
		if _, err := r.db.AddBenchmark(ctx, result); err != nil {
			return err
		}
	}
	return nil
}

// tail is the end of a command's output, where it says what went wrong.
func tail(output string) string {
	return output[max(0, len(output)-2000):]
}
