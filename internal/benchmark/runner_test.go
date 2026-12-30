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
	if got := runner.Status().Installed; !slices.Equal(got, []statistics.Suite{statistics.SuiteQualityBench}) {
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
		case body.Suite == "microbenchmark" && len(body.Env) == 1 && body.Env["OPENCAST_BENCH_KEY"] == "key":
			fmt.Fprint(w, microBenchmarkFile)
		case body.Suite == "qualitybench" && len(body.Env) == 2 && body.Env["QUALITYBENCH_API_KEY"] == "key" && body.Env["QUALITYBENCH_NO_UPDATE_CHECK"] == "1":
			fmt.Fprint(w, qualityBenchFile)
		default:
			http.Error(w, "unexpected environment", http.StatusInternalServerError)
		}
	})
	db, sidecar, origin := database(t), serve(t, tools), serve(t, fleet)
	runner := NewRunner(t.Context(), db, radiance.New(origin, "key"), origin, "key",
		map[statistics.Suite]string{statistics.SuiteBetterBench: sidecar, statistics.SuiteMicroBenchmark: sidecar, statistics.SuiteQualityBench: sidecar})
	for _, run := range []Run{{statistics.SuiteBetterBench, "pool", true}, {statistics.SuiteQualityBench, "pool", false}, {statistics.SuiteQualityBench, "kept", false},
		{statistics.SuiteMicroBenchmark, "pool", false}, {statistics.SuiteMicroBenchmark, "kept", true}} {
		if err := runner.Start(run, "max"); err != nil {
			t.Fatal(err)
		}
		runner.Wait()
		results, err := db.Statistics.Benchmarks(t.Context(), run.Suite, run.Model)
		if status := runner.Status(); err != nil || len(results) != 1 || status.Runs[0].Status != "done" || status.Runs[0].Requester != "max" {
			t.Fatalf("%+v: results %+v, status %+v, %v", run, results, status, err)
		}
	}
	base := " run --endpoint " + origin + "/v1 --model "
	want := []string{
		"pin b", "betterbench" + base + "pool --no-html --no-update-check --quick", "unpin b",
		"pin b", "qualitybench" + base + "pool --yes --sandbox native --concurrency 8 --thinking on --thinking-max-tokens 8192", "unpin b",
		"qualitybench" + base + "kept --yes --sandbox native --concurrency 4 --thinking off",
		"pin b", "microbenchmark" + base + "pool --concurrency 8", "unpin b",
		"microbenchmark" + base + "kept --concurrency 4 --text-only --quick",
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
	if got := runner.Status().Runs[0]; got.Status != "failed" || got.Error != "the benchmark failed: 500 Internal Server Error" {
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
	runner.Stop()
	runner.Wait()
	select {
	case <-stopped:
	default:
		t.Fatal("the sidecar was not told to stop")
	}
	results, err := db.Statistics.Benchmarks(t.Context(), "", "")
	// The run waiting behind it stops too, newest first.
	if status := runner.Status(); err != nil || len(results) != 0 || len(status.Runs) != 2 || status.Runs[0].Status != "stopped" || status.Runs[1].Status != "stopped" {
		t.Fatalf("results %+v, status %+v, %v", results, status, err)
	}
}

func init() {
	videoPoll = time.Millisecond
}

// A media test asks Radiance for an image or a video, measures it and keeps nothing; several run
// in turn, each with its own row.
func TestMediaTestsRunInTurnAndKeepNothing(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(radiancefake.New())
	t.Cleanup(server.Close)
	db := database(t)
	runner := NewRunner(t.Context(), db, radiance.New(server.URL, "key"), server.URL, "key", nil)
	if got := runner.Status().Installed; !slices.Equal(got, []statistics.Suite{statistics.SuiteMediaBench, statistics.SuiteMedia}) {
		t.Fatalf("installed %v", got)
	}
	for _, model := range []string{radiancefake.ImageModel, radiancefake.VideoModel, "missing"} {
		if err := runner.Start(Run{Suite: statistics.SuiteMedia, Model: model}, "max"); err != nil {
			t.Fatal(err)
		}
	}
	runner.Wait()
	runs := runner.Status().Runs
	if len(runs) != 3 || runs[0].Status != "failed" || runs[0].Error == "" || runs[0].Model != "missing" {
		t.Fatalf("runs %+v", runs)
	}
	for _, run := range runs[1:] {
		if run.Status != "done" || run.Bytes == 0 || run.Seconds == 0 {
			t.Fatalf("run %+v", run)
		}
	}
	if results, err := db.Statistics.Benchmarks(t.Context(), "", ""); err != nil || len(results) != 0 {
		t.Fatalf("stored results %+v, %v", results, err)
	}
}
