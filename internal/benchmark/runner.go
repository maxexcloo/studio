package benchmark

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/wording"
)

var ErrNotInstalled = errors.New("this benchmark isn't installed where Studio runs")

// Runner runs one benchmark at a time against Radiance, the rest waiting their turn in the
// database, so a restart loses none (#5881), with the
// tools' own commands, through sidecars that run them or, for MediaBench, by asking Radiance itself.
type Runner struct {
	db *store.Store
	// ctx ends a run when Studio stops.
	ctx      context.Context
	endpoint string
	key      string
	// radiance pins the model under test, describes it and runs MediaBench; nil does neither.
	radiance *radiance.Client
	commands map[statistics.Suite]string
	// Vision is the model that scores what MediaBench makes, asked as each run is scored; nil, or an
	// empty one, scores none.
	Vision func() string

	wg sync.WaitGroup
	mu sync.Mutex
	// patient is until when a sidecar that doesn't answer is waited for, as it may be starting too.
	patient  time.Time
	working  bool
	stopping bool
	// cancel ends the run under way; nil between runs.
	cancel context.CancelFunc
	// pause is how long passes between looks at a Radiance that doesn't answer.
	pause time.Duration
}

// mostStarts is how often a run begins before it fails, as Studio or Radiance stopped under it each
// time. A run that takes Radiance down with it therefore can't do so for ever.
const mostStarts = 2

// errAway ends a run whose results may be short, as Radiance was gone at its end.
var errAway = errors.New("Radiance stopped answering")

// sidecarStart is how long a sidecar has to answer once Studio starts.
const sidecarStart = 2 * time.Minute

// Status is what the runner offers and the runs asked for, newest first.
type Status struct {
	// Installed lists the suites whose command Studio finds or whose sidecar answers, and
	// MediaBench where Studio reaches Radiance.
	Installed []statistics.Suite `json:"installed"`
	Runs      []Entry            `json:"runs"`
}

// Run is a benchmark run asked for; Quick runs the suite's short form.
type Run struct {
	Suite statistics.Suite `json:"suite"`
	Model string           `json:"model"`
	Quick bool             `json:"quick"`
}

// Request asks for a suite on a model, or for every installed one that runs it where Suite is empty.
type Request struct {
	Suite statistics.Suite `json:"suite,omitempty"`
	Model string           `json:"model"`
	Quick bool             `json:"quick"`
}

// Entry is a run asked for, with its model named.
type Entry struct {
	// ModelName is the model as people read it, which the API fills in.
	ModelName string `json:"modelName,omitempty"`
	statistics.BenchmarkRun
}

// NewRunner runs the commands against the Radiance at url; a command may be a name on the PATH
// or a sidecar's HTTP URL.
func NewRunner(ctx context.Context, db *store.Store, client *radiance.Client, url, key string, commands map[statistics.Suite]string) *Runner {
	return &Runner{ctx: ctx, db: db, radiance: client, endpoint: strings.TrimRight(url, "/") + "/v1", key: key, commands: commands, pause: 10 * time.Second}
}

func sidecar(command string) bool {
	return strings.HasPrefix(command, "http://") || strings.HasPrefix(command, "https://")
}

// find returns a suite's command, or its sidecar's URL if it answers within a second; MediaBench
// has none and needs only Radiance.
func (r *Runner) find(suite statistics.Suite) (string, error) {
	if suite.Media() {
		if r.radiance == nil {
			return "", ErrNotInstalled
		}
		return "", nil
	}
	command := r.commands[suite]
	if !sidecar(command) {
		return exec.LookPath(command)
	}
	command = strings.TrimRight(command, "/")
	ctx, cancel := context.WithTimeout(r.ctx, time.Second)
	defer cancel()
	_, err := call(ctx, http.MethodGet, command+"/healthz", nil)
	return command, err
}

func (r *Runner) Status(ctx context.Context) (Status, error) {
	status := Status{Installed: []statistics.Suite{}, Runs: []Entry{}}
	if r == nil {
		return status, nil
	}
	suites := []statistics.Suite{statistics.SuiteBetterBench, statistics.SuiteMediaBench, statistics.SuiteQualityBench}
	// Suites sharing one sidecar URL probe /healthz only once.
	type probe struct {
		suite statistics.Suite
		ok    bool
	}
	probes := map[string]*probe{}
	keys := make([]string, len(suites))
	for i, suite := range suites {
		key := string(suite)
		if !suite.Media() {
			if cmd := strings.TrimRight(r.commands[suite], "/"); sidecar(cmd) {
				key = "url:" + cmd
			}
		}
		keys[i] = key
		if _, seen := probes[key]; !seen {
			probes[key] = &probe{suite: suite}
		}
	}
	var wg sync.WaitGroup
	for _, p := range probes {
		wg.Go(func() {
			_, err := r.find(p.suite)
			p.ok = err == nil
		})
	}
	wg.Wait()
	for i, suite := range suites {
		if probes[keys[i]].ok {
			status.Installed = append(status.Installed, suite)
		}
	}
	runs, err := r.db.Statistics.BenchmarkRuns(ctx)
	for _, run := range runs {
		status.Runs = append(status.Runs, Entry{BenchmarkRun: run})
	}
	return status, err
}

// Start queues a run for requester, which begins once those before it end and records its
// results when it finishes.
func (r *Runner) Start(run Run, requester string) error {
	if r == nil {
		return ErrNotInstalled
	}
	if _, err := r.find(run.Suite); err != nil {
		return ErrNotInstalled
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopping || r.ctx.Err() != nil {
		return context.Canceled
	}
	if err := r.db.Statistics.QueueBenchmarkRun(r.ctx, statistics.BenchmarkRun{Suite: run.Suite, Model: run.Model, Quick: run.Quick, Requester: requester}); err != nil {
		return err
	}
	r.begin()
	return nil
}

// Resume goes on with the runs Studio last stopped with, the one under way from its beginning.
func (r *Runner) Resume() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.patient = time.Now().Add(sidecarStart)
	r.begin()
}

// begin works through the queue unless that is under way; the caller holds mu.
func (r *Runner) begin() {
	if !r.working {
		r.working = true
		r.wg.Go(r.work)
	}
}

// away says whether Radiance fails to answer three times in a row, as a busy one may miss one.
func (r *Runner) away() bool {
	if r.radiance == nil {
		return false
	}
	for i := range 3 {
		if i > 0 {
			select {
			case <-r.ctx.Done():
				return false
			case <-time.After(r.pause):
			}
		}
		ctx, cancel := context.WithTimeout(r.ctx, 5*time.Second)
		err := r.radiance.Health(ctx)
		cancel()
		if err == nil {
			return false
		}
	}
	return true
}

// waiting says whether a run has yet to end.
func (r *Runner) waiting() bool {
	runs, err := r.db.Statistics.BenchmarkRuns(r.ctx)
	return err == nil && slices.ContainsFunc(runs, func(run statistics.BenchmarkRun) bool { return run.Status == "queued" || run.Status == "running" })
}

// work runs the queued runs in turn until none is left. They wait while Radiance is away, or each
// would fail in turn.
func (r *Runner) work() {
	for {
		for r.waiting() && r.away() {
		}
		r.mu.Lock()
		entry, err := r.db.Statistics.StartBenchmarkRun(r.ctx)
		if err != nil {
			if !errors.Is(err, sql.ErrNoRows) && r.ctx.Err() == nil {
				slog.Error("benchmark queue", "error", err)
			}
			r.working = false
			r.mu.Unlock()
			return
		}
		ctx, cancel := context.WithCancel(r.ctx)
		r.cancel = cancel
		r.mu.Unlock()

		if entry.Starts > mostStarts {
			err = errors.New("Studio or Radiance stopped twice while this ran")
		} else {
			err = r.perform(ctx, Run{Suite: entry.Suite, Model: entry.Model, Quick: entry.Quick})
		}
		lost := err != nil && ctx.Err() == nil && entry.Starts <= mostStarts && (errors.Is(err, errAway) || r.away())
		r.mu.Lock()
		// A run cut short was recorded by Stop, or is left running for Resume where Studio is stopping.
		if err == nil || ctx.Err() == nil {
			entry.Status = "done"
			if lost {
				slog.Warn("benchmark run waits for Radiance", "suite", entry.Suite, "model", entry.Model, "error", err)
				entry.Status = "queued"
			} else if err != nil {
				slog.Warn("benchmark run", "suite", entry.Suite, "model", entry.Model, "error", err)
				entry.Status, entry.Error = "failed", wording.Truncate(err.Error(), 500)
			}
			if err := r.db.Statistics.EndBenchmarkRun(context.WithoutCancel(ctx), entry); err != nil {
				slog.Error("benchmark run not recorded", "suite", entry.Suite, "model", entry.Model, "error", err)
			}
		}
		cancel()
		r.cancel = nil
		r.mu.Unlock()
	}
}

// perform runs one benchmark to its end.
func (r *Runner) perform(ctx context.Context, run Run) error {
	command, err := r.find(run.Suite)
	for err != nil && sidecar(r.commands[run.Suite]) && time.Now().Before(r.patient) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
		command, err = r.find(run.Suite)
	}
	switch {
	case err != nil:
		return ErrNotInstalled
	case run.Suite == statistics.SuiteMediaBench:
		return r.mediaBench(ctx, run)
	}
	return r.run(ctx, command, run)
}

// Stop ends the run under way and those waiting, without results, for good.
func (r *Runner) Stop() error {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.db.Statistics.StopBenchmarkRuns(r.ctx); err != nil {
		return err
	}
	if r.cancel != nil {
		r.cancel()
	}
	return nil
}

// Wait returns once no run is under way.
func (r *Runner) Wait() {
	if r.ctx.Err() != nil {
		r.mu.Lock()
		r.stopping = true
		r.mu.Unlock()
	}
	r.wg.Wait()
}

func (r *Runner) run(ctx context.Context, command string, run Run) error {
	model, fleet, unpin := r.hold(ctx, run.Model)
	defer unpin()
	args := []string{"run", "--endpoint", r.endpoint, "--model", run.Model}
	env := map[string]string{}
	switch run.Suite {
	case statistics.SuiteBetterBench:
		args = append(args, "--no-html", "--no-update-check")
		env["BETTERBENCH_API_KEY"] = r.key
	default:
		args = append(args, "--yes")
		env["QUALITYBENCH_API_KEY"] = r.key
		env["QUALITYBENCH_NO_UPDATE_CHECK"] = "1"
	}
	if run.Quick {
		args = append(args, "--quick")
	}
	execute := local
	if sidecar(command) {
		execute = remote
		if run.Suite == statistics.SuiteQualityBench {
			args = append(args, qualityFlags(model, fleet)...)
		}
	}
	raw, err := execute(ctx, command, run.Suite, args, env)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return err
	}
	// The tools leave out requests that fail, so a run Radiance left part way through still reads well.
	if r.away() {
		return errAway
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
		result.Model, result.Provider = run.Model, provenance.ProviderRadiance
		// Kept even as Studio stops, or the run would start again and record the first ones twice.
		if _, err := r.db.Statistics.AddBenchmark(context.WithoutCancel(ctx), result); err != nil {
			return err
		}
	}
	return nil
}

// hold pins the model a run reaches, so background work can't evict it, until the returned func is
// called. It also returns what Radiance says of the model, empty where it doesn't. A model pinned
// already stays pinned.
func (r *Runner) hold(ctx context.Context, id string) (radiance.Model, radiance.FleetModel, func()) {
	var model radiance.Model
	var state radiance.FleetModel
	if r.radiance == nil {
		return model, state, func() {}
	}
	models, err := r.radiance.Catalogue(ctx, r.db.Models, accounts.Account{Access: accounts.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}})
	if err != nil {
		slog.Info("benchmark model card", "model", id, "error", err)
	}
	if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == id }); i >= 0 {
		model = models[i]
	}
	// Radiance pins a pool's members, not the pool.
	if model.Virtual {
		switch {
		case model.RoutesTo != "":
			id = model.RoutesTo
		case len(model.Pool) > 0:
			id = model.Pool[0]
		}
	}
	fleet, err := r.radiance.FleetLoad(ctx)
	if err != nil {
		slog.Info("benchmark fleet", "model", id, "error", err)
		return model, state, func() {}
	}
	if i := slices.IndexFunc(fleet.Models, func(m radiance.FleetModel) bool { return m.ID == id }); i >= 0 {
		state = fleet.Models[i]
	}
	if state.ID == "" || state.Pinned {
		return model, state, func() {}
	}
	if err := r.radiance.ModelAction(ctx, id, "pin"); err != nil {
		slog.Info("benchmark pin", "model", id, "error", err)
	}
	// A pin that failed on Studio's side may still have reached Radiance.
	return model, state, func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		if err := r.radiance.ModelAction(ctx, id, "unpin"); err != nil {
			slog.Info("benchmark unpin", "model", id, "error", err)
		}
	}
}

// concurrency is how many requests a benchmark sends a model at once: as many as it runs, at most
// 8, and one while Radiance doesn't say.
func concurrency(fleet radiance.FleetModel) int { return min(max(fleet.MaxNumSeqs, 1), 8) }

// qualityFlags fits a sidecar's QualityBench run to the model. A sidecar has no Docker to sandbox
// the model's code in, being a container itself.
func qualityFlags(model radiance.Model, fleet radiance.FleetModel) []string {
	flags := []string{"--sandbox", "native"}
	if fleet.MaxNumSeqs > 0 {
		flags = append(flags, "--concurrency", strconv.Itoa(concurrency(fleet)))
	}
	if model.Capabilities.Reasoning {
		return append(flags, "--thinking", "on", "--thinking-max-tokens", "8192")
	}
	return append(flags, "--thinking", "off")
}

// local runs a suite's command and returns the results file it wrote.
func local(ctx context.Context, command string, suite statistics.Suite, args []string, keys map[string]string) ([]byte, error) {
	dir, err := os.MkdirTemp("", "studio-benchmark-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	out := filepath.Join(dir, "results.json")
	// The tools get Radiance's key and none of Studio's other secrets.
	env := []string{}
	for _, name := range []string{"PATH", "HOME", "TMPDIR", "LANG", "DOCKER_HOST"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	for name, value := range keys {
		env = append(env, name+"="+value)
	}
	cmd := exec.CommandContext(ctx, command, append(args, "--out", out)...)
	cmd.Dir, cmd.Env = dir, env
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 5 * time.Second
	output, failed := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	// QualityBench exits with an error when one task failed, its results still written.
	raw, err := os.ReadFile(out)
	if err != nil {
		if failed == nil {
			return nil, errors.New("the benchmark wrote no results")
		}
		slog.Warn("benchmark output", "suite", suite, "output", tail(string(output)))
		return nil, fmt.Errorf("the benchmark failed: %w", failed)
	}
	return raw, nil
}

// remote has the sidecar at url run a suite, adding its own --out, and returns the results file it
// answers with once the run ends.
func remote(ctx context.Context, url string, suite statistics.Suite, args []string, env map[string]string) ([]byte, error) {
	body, err := json.Marshal(map[string]any{"suite": suite, "args": args, "env": env})
	if err != nil {
		return nil, err
	}
	raw, err := call(ctx, http.MethodPost, url+"/run", body)
	if ctx.Err() != nil {
		stop, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if _, err := call(stop, http.MethodPost, url+"/stop", nil); err != nil {
			slog.Warn("benchmark stop", "suite", suite, "error", err)
		}
		return nil, ctx.Err()
	}
	if err != nil {
		slog.Warn("benchmark output", "suite", suite, "output", tail(string(raw)))
		return nil, fmt.Errorf("the benchmark failed: %w", err)
	}
	return raw, nil
}

// call asks a sidecar and returns its answer's body, with an error unless the status is 2xx.
func call(ctx context.Context, method, url string, body []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	const maxSidecarResponse = 64 << 20
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxSidecarResponse+1))
	if err == nil && len(raw) > maxSidecarResponse {
		err = errors.New("sidecar response exceeded 64 MiB")
	}
	if err == nil && (res.StatusCode < 200 || res.StatusCode > 299) {
		err = errors.New(res.Status)
	}
	return raw, err
}

// tail is the end of a command's output, where it says what went wrong.
func tail(output string) string {
	return output[max(0, len(output)-2000):]
}
