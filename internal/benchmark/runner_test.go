package benchmark

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

const betterBenchFile = `{"betterbench_version":"0.9","env":{"timestamp":"2026-12-01T10:00:00+0000","model":"talker"},
	"single_stream":{"code":[{"ok":true,"ttft_ms":100,"decode_tps":40}]}}`

const qualityBenchFile = `{"qualitybench_version":"1.2","model":"talker","generated":"2026-12-01T10:00+11:00",
	"tasks":[{"id":"gsm8k","label":"GSM8K","on":{"k":9,"n":10,"acc":90}}]}`

func database(t *testing.T) *store.Store {
	t.Helper()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func status(t *testing.T, runner *Runner) Status {
	t.Helper()
	status, err := runner.Status(context.WithoutCancel(t.Context()))
	if err != nil {
		t.Fatal(err)
	}
	return status
}

func serve(t *testing.T, mux *http.ServeMux) string {
	t.Helper()
	mux.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server.URL
}

func TestStatusOffersSidecarsThatAnswer(t *testing.T) {
	t.Parallel()
	// A sidecar that is down keeps its port and hangs up, as a parallel test would take a closed one.
	down, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { down.Close() })
	go func() {
		for {
			conn, err := down.Accept()
			if err != nil {
				return
			}
			conn.Close()
		}
	}()
	runner := NewRunner(t.Context(), database(t), nil, "http://radiance", "key", map[statistics.Suite]string{
		statistics.SuiteBetterBench: "http://" + down.Addr().String(), statistics.SuiteQualityBench: serve(t, http.NewServeMux()) + "/"})
	if got := status(t, runner).Installed; !slices.Equal(got, []statistics.Suite{statistics.SuiteQualityBench}) {
		t.Fatalf("installed %v", got)
	}
	if err := runner.Start(Run{Suite: statistics.SuiteBetterBench, Model: "chat"}, "max"); err != ErrNotInstalled {
		t.Fatalf("starting a sidecar that is down: %v", err)
	}
}

// A sidecar's runs are recorded, and the model they reach is pinned until they end unless it
// was pinned already.
func TestSidecarRuns(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var events []string
	record := func(event string) {
		mu.Lock()
		defer mu.Unlock()
		events = append(events, event)
	}
	fleet := http.NewServeMux()
	fleet.HandleFunc("GET /v1/models", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"data":[{"id":"pool","virtual":true,"pool":["a","b"],"routes_to":"b","capabilities":{"chat":true,"image":true,"reasoning":true}},
			{"id":"kept","capabilities":{"chat":true}}]}`)
	})
	fleet.HandleFunc("GET /admin/fleet", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"models":[{"id":"a"},{"id":"b","max_num_seqs":32},{"id":"kept","pinned":true,"max_num_seqs":4}]}`)
	})
	fleet.HandleFunc("POST /admin/models/{name}/{action}", func(w http.ResponseWriter, r *http.Request) {
		record(r.PathValue("action") + " " + r.PathValue("name"))
	})
	tools := http.NewServeMux()
	tools.HandleFunc("POST /run", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Suite string
			Args  []string
			Env   map[string]string
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		record(body.Suite + " " + strings.Join(body.Args, " "))
		switch {
		case body.Suite == "betterbench" && len(body.Env) == 1 && body.Env["BETTERBENCH_API_KEY"] == "key":
			fmt.Fprint(w, betterBenchFile)
		case body.Suite == "qualitybench" && len(body.Env) == 2 && body.Env["QUALITYBENCH_API_KEY"] == "key" && body.Env["QUALITYBENCH_NO_UPDATE_CHECK"] == "1":
			fmt.Fprint(w, qualityBenchFile)
		default:
			http.Error(w, "unexpected environment", http.StatusInternalServerError)
		}
	})
	db, sidecar, origin := database(t), serve(t, tools), serve(t, fleet)
	runner := NewRunner(t.Context(), db, radiance.New(origin, "key"), origin, "key",
		map[statistics.Suite]string{statistics.SuiteBetterBench: sidecar, statistics.SuiteQualityBench: sidecar})
	for _, run := range []Run{{statistics.SuiteBetterBench, "pool", true}, {statistics.SuiteQualityBench, "pool", false}, {statistics.SuiteQualityBench, "kept", false}} {
		if err := runner.Start(run, "max"); err != nil {
			t.Fatal(err)
		}
		runner.Wait()
		results, err := db.Statistics.Benchmarks(t.Context(), run.Suite, run.Model)
		if status := status(t, runner); err != nil || len(results) != 1 || status.Runs[0].Status != "done" || status.Runs[0].Requester != "max" {
			t.Fatalf("%+v: results %+v, status %+v, %v", run, results, status, err)
		}
	}
	base := " run --endpoint " + origin + "/v1 --model "
	want := []string{
		"pin b", "betterbench" + base + "pool --no-html --no-update-check --quick", "unpin b",
		"pin b", "qualitybench" + base + "pool --yes --sandbox native --concurrency 8 --thinking on --thinking-max-tokens 8192", "unpin b",
		"qualitybench" + base + "kept --yes --sandbox native --concurrency 4 --thinking off",
	}
	if !slices.Equal(events, want) {
		t.Fatalf("events:\n%s\nwant:\n%s", strings.Join(events, "\n"), strings.Join(want, "\n"))
	}
}

func TestSidecarFailureIsReported(t *testing.T) {
	t.Parallel()
	tools := http.NewServeMux()
	tools.HandleFunc("POST /run", func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "no such model", http.StatusInternalServerError)
	})
	runner := NewRunner(t.Context(), database(t), nil, "http://radiance", "key", map[statistics.Suite]string{statistics.SuiteBetterBench: serve(t, tools)})
	if err := runner.Start(Run{Suite: statistics.SuiteBetterBench, Model: "chat"}, "max"); err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	if got := status(t, runner).Runs[0]; got.Status != "failed" || got.Error != "the benchmark failed: 500 Internal Server Error" {
		t.Fatalf("run %+v", got)
	}
}

func TestStopEndsASidecarsRun(t *testing.T) {
	t.Parallel()
	started, stopped := make(chan struct{}), make(chan struct{})
	ended, end := context.WithCancel(t.Context())
	defer end()
	tools := http.NewServeMux()
	tools.HandleFunc("POST /run", func(_ http.ResponseWriter, r *http.Request) {
		var body any
		_ = json.NewDecoder(r.Body).Decode(&body)
		close(started)
		select {
		case <-r.Context().Done():
		case <-ended.Done():
		}
	})
	tools.HandleFunc("POST /stop", func(http.ResponseWriter, *http.Request) { close(stopped) })
	db := database(t)
	runner := NewRunner(t.Context(), db, nil, "http://radiance", "key", map[statistics.Suite]string{statistics.SuiteBetterBench: serve(t, tools)})
	if err := runner.Start(Run{Suite: statistics.SuiteBetterBench, Model: "chat"}, "max"); err != nil {
		t.Fatal(err)
	}
	if err := runner.Start(Run{Suite: statistics.SuiteBetterBench, Model: "next"}, "max"); err != nil {
		t.Fatal(err)
	}
	<-started
	if err := runner.Stop(); err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	select {
	case <-stopped:
	default:
		t.Fatal("the sidecar was not told to stop")
	}
	results, err := db.Statistics.Benchmarks(t.Context(), "", "")
	// The run waiting behind it stops too, newest first.
	if status := status(t, runner); err != nil || len(results) != 0 || len(status.Runs) != 2 || status.Runs[0].Status != "stopped" || status.Runs[1].Status != "stopped" {
		t.Fatalf("results %+v, status %+v, %v", results, status, err)
	}
}

// A bench is a sidecar that says which model it is asked to run and holds the run until told to
// finish it, or until Studio hangs up.
type bench struct {
	url    string
	asked  chan string
	finish chan struct{}
}

func newBench(t *testing.T) bench {
	t.Helper()
	b := bench{asked: make(chan string), finish: make(chan struct{})}
	tools := http.NewServeMux()
	tools.HandleFunc("POST /run", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Args []string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		b.asked <- body.Args[slices.Index(body.Args, "--model")+1]
		select {
		case <-r.Context().Done():
		case <-b.finish:
			fmt.Fprint(w, betterBenchFile)
		}
	})
	tools.HandleFunc("POST /stop", func(http.ResponseWriter, *http.Request) {})
	b.url = serve(t, tools)
	return b
}

// studio starts a runner on db as Studio does, and returns what stops it.
func (b bench) studio(t *testing.T, db *store.Store) (*Runner, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	runner := NewRunner(ctx, db, nil, "http://radiance", "key", map[statistics.Suite]string{statistics.SuiteBetterBench: b.url})
	runner.Resume()
	stop := func() { cancel(); runner.Wait() }
	t.Cleanup(stop)
	return runner, stop
}

func ask(t *testing.T, runner *Runner, requester string, models ...string) {
	t.Helper()
	for _, model := range models {
		if err := runner.Start(Run{Suite: statistics.SuiteBetterBench, Model: model, Quick: true}, requester); err != nil {
			t.Fatal(err)
		}
	}
}

// told is the runs, newest first, as "model status", with what else is said of them.
func told(t *testing.T, runner *Runner) []string {
	t.Helper()
	var out []string
	for _, run := range status(t, runner).Runs {
		line := run.Model + " " + run.Status
		if run.Restarted {
			line += ", again"
		}
		if run.Error != "" {
			line += ": " + run.Error
		}
		out = append(out, line)
	}
	return out
}

// Studio stopping isn't a person stopping: the runs go on in their order when it starts.
func TestRunsGoOnAfterARestart(t *testing.T) {
	t.Parallel()
	db, b := database(t), newBench(t)
	runner, stop := b.studio(t, db)
	ask(t, runner, "max", "first", "second")
	ask(t, runner, "ada", "third")
	<-b.asked
	b.finish <- struct{}{}
	if got := <-b.asked; got != "second" {
		t.Fatalf("running %s", got)
	}
	stop()

	runner, _ = b.studio(t, db)
	if got := <-b.asked; got != "second" {
		t.Fatalf("went on with %s", got)
	}
	if got, want := told(t, runner), []string{"third queued", "second running, again", "first done"}; !slices.Equal(got, want) {
		t.Fatalf("after a restart %q, want %q", got, want)
	}
	b.finish <- struct{}{}
	if got := <-b.asked; got != "third" {
		t.Fatalf("then ran %s", got)
	}
	b.finish <- struct{}{}
	runner.Wait()
	if got, want := told(t, runner), []string{"third done", "second done, again", "first done"}; !slices.Equal(got, want) {
		t.Fatalf("at the end %q, want %q", got, want)
	}
	if runs := status(t, runner).Runs; runs[0].Requester != "ada" || runs[1].Requester != "max" || !runs[0].Quick {
		t.Fatalf("runs %+v", runs)
	}
	if results, err := db.Statistics.Benchmarks(t.Context(), "", ""); err != nil || len(results) != 3 {
		t.Fatalf("results %+v, %v", results, err)
	}
}

func TestARunStudioStopsUnderTwiceFails(t *testing.T) {
	t.Parallel()
	db, b := database(t), newBench(t)
	runner, stop := b.studio(t, db)
	ask(t, runner, "max", "heavy", "next")
	for range 2 {
		if got := <-b.asked; got != "heavy" {
			t.Fatalf("running %s", got)
		}
		stop()
		runner, stop = b.studio(t, db)
	}
	if got := <-b.asked; got != "next" {
		t.Fatalf("running %s", got)
	}
	if got, want := told(t, runner), []string{"next running", "heavy failed, again: Studio or Radiance stopped twice while this ran"}; !slices.Equal(got, want) {
		t.Fatalf("runs %q, want %q", got, want)
	}
}

// Radiance going away part way puts its run back at the front and holds the rest until it answers;
// a run that loses it twice fails, and the next goes on.
func TestRunsWaitWhileRadianceIsAway(t *testing.T) {
	t.Parallel()
	db, b := database(t), newBench(t)
	var gone atomic.Bool
	fake := radiancefake.New()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if gone.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithCancel(t.Context())
	runner := NewRunner(ctx, db, radiance.New(server.URL, "key"), server.URL, "key", map[statistics.Suite]string{statistics.SuiteBetterBench: b.url})
	runner.pause = time.Millisecond
	t.Cleanup(func() { cancel(); runner.Wait() })
	ask(t, runner, "max", "heavy", "next")
	for i := range 2 {
		if got := <-b.asked; got != "heavy" {
			t.Fatalf("running %s", got)
		}
		gone.Store(true)
		// The tool still writes what it measured before Radiance went.
		b.finish <- struct{}{}
		want := []string{"next queued", "heavy queued"}
		if i > 0 {
			want[1] += ", again"
		}
		for deadline := time.Now().Add(10 * time.Second); !slices.Equal(told(t, runner), want); time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("while away %q, want %q", told(t, runner), want)
			}
		}
		select {
		case got := <-b.asked:
			t.Fatalf("%s ran while Radiance was away", got)
		case <-time.After(50 * time.Millisecond):
		}
		gone.Store(false)
	}
	if got := <-b.asked; got != "next" {
		t.Fatalf("running %s", got)
	}
	b.finish <- struct{}{}
	runner.Wait()
	if got, want := told(t, runner), []string{"next done", "heavy failed, again: Studio or Radiance stopped twice while this ran"}; !slices.Equal(got, want) {
		t.Fatalf("runs %q, want %q", got, want)
	}
	if results, err := db.Statistics.Benchmarks(t.Context(), "", ""); err != nil || len(results) != 1 {
		t.Fatalf("results %+v, %v", results, err)
	}
}

func TestRunsAPersonStoppedStayStopped(t *testing.T) {
	t.Parallel()
	db, b := database(t), newBench(t)
	runner, stop := b.studio(t, db)
	ask(t, runner, "max", "first", "second")
	<-b.asked
	if err := runner.Stop(); err != nil {
		t.Fatal(err)
	}
	stop()
	runner, _ = b.studio(t, db)
	runner.Wait()
	if got, want := told(t, runner), []string{"second stopped", "first stopped"}; !slices.Equal(got, want) {
		t.Fatalf("runs %q, want %q", got, want)
	}
}

// A sidecar that starts with Studio may answer after it, which mustn't fail every run waiting.
func TestRunsWaitForASidecarThatIsStarting(t *testing.T) {
	t.Parallel()
	db := database(t)
	var checks atomic.Int32
	tools := http.NewServeMux()
	tools.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		if checks.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	})
	tools.HandleFunc("POST /run", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, betterBenchFile) })
	server := httptest.NewServer(tools)
	t.Cleanup(server.Close)
	if err := db.Statistics.QueueBenchmarkRun(t.Context(), statistics.BenchmarkRun{Suite: statistics.SuiteBetterBench, Model: "talker"}); err != nil {
		t.Fatal(err)
	}
	runner, _ := bench{url: server.URL}.studio(t, db)
	runner.Wait()
	if got := told(t, runner); !slices.Equal(got, []string{"talker done"}) {
		t.Fatalf("runs %q", got)
	}
}

// However many runs wait, the last 50 that ended stay listed.
func TestEndedRunsAreTrimmedApartFromThoseWaiting(t *testing.T) {
	t.Parallel()
	db := database(t)
	queue := func(n int) {
		for range n {
			if err := db.Statistics.QueueBenchmarkRun(t.Context(), statistics.BenchmarkRun{Suite: statistics.SuiteMediaBench, Model: "m"}); err != nil {
				t.Fatal(err)
			}
		}
	}
	queue(60)
	if err := db.Statistics.StopBenchmarkRuns(t.Context()); err != nil {
		t.Fatal(err)
	}
	queue(60)
	runs, err := db.Statistics.BenchmarkRuns(t.Context())
	if err != nil || len(runs) != 110 || runs[59].Status != "queued" || runs[60].Status != "stopped" {
		t.Fatalf("%d runs, %v", len(runs), err)
	}
}

func init() {
	videoPoll = time.Millisecond
}

// MediaBench needs only Radiance; several runs go in turn, each with its own row, and one that fails
// doesn't hold up the rest.
func TestMediaBenchRunsInTurn(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(radiancefake.New())
	t.Cleanup(server.Close)
	db := database(t)
	runner := NewRunner(t.Context(), db, radiance.New(server.URL, "key"), server.URL, "key", nil)
	if got := status(t, runner).Installed; !slices.Equal(got, []statistics.Suite{statistics.SuiteMediaBench}) {
		t.Fatalf("installed %v", got)
	}
	for _, model := range []string{radiancefake.ImageModel, "missing", radiancefake.VideoModel} {
		if err := runner.Start(Run{Suite: statistics.SuiteMediaBench, Model: model, Quick: true}, "max"); err != nil {
			t.Fatal(err)
		}
	}
	runner.Wait()
	runs := status(t, runner).Runs
	if len(runs) != 3 || runs[1].Status != "failed" || runs[1].Error == "" || runs[1].Model != "missing" || runs[0].Status != "done" || runs[2].Status != "done" {
		t.Fatalf("runs %+v", runs)
	}
	if results, err := db.Statistics.Benchmarks(t.Context(), "", ""); err != nil || len(results) != 2 {
		t.Fatalf("stored results %+v, %v", results, err)
	}
}
