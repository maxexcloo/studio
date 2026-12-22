package httpapi_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/store"
)

const betterBenchFile = `{"schema":2,"betterbench_version":"0.9","env":{"timestamp":"2026-12-01T10:00:00+0000","model":"talker"},
	"single_stream":{"code":[{"ok":true,"ttft_ms":100,"decode_tps":40},{"ok":true,"ttft_ms":300,"decode_tps":60},{"ok":false,"decode_tps":1}]},
	"prefill":[{"target_depth":512,"pp_tps":[900,1100],"ttft_ms":[1,2]},{"target_depth":9000,"skipped":"too long"}]}`

const qualityBenchFile = `{"schema_version":1,"qualitybench_version":"1.2","model":"talker","generated":"2026-12-01T10:00+11:00","env":{},
	"tasks":[{"id":"gsm8k","label":"GSM8K","off":{"k":8,"n":10,"acc":80},"on":{"k":9,"n":10,"acc":90}},
	{"id":"bfcl","label":"BFCL","off":{"k":6,"n":10,"acc":60}}]}`

func TestBenchmarksTakeToolFilesAndStudioResults(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	speed := readJSON[[]store.Benchmark](t, request(t, f, "POST", "/api/admin/benchmarks", betterBenchFile, nil, 201))
	if len(speed) != 1 || speed[0].Suite != store.SuiteBetterBench || speed[0].Provider != store.ProviderRadiance || *speed[0].Metrics.DecodeMedian != 50 ||
		*speed[0].Metrics.Prefill != 1000 || *speed[0].Metrics.TTFTMs != 200 || speed[0].RanAt != time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC).UnixMilli() {
		t.Fatalf("BetterBench result: %+v", speed)
	}
	quality := readJSON[[]store.Benchmark](t, request(t, f, "POST", "/api/admin/benchmarks?model=cloud/talker", qualityBenchFile, nil, 201))
	if len(quality) != 2 || quality[0].Reasoning != "off" || *quality[0].Score != 70 || quality[1].Reasoning != "on" || *quality[1].Score != 90 ||
		quality[0].Tasks["GSM8K"] != 80 || quality[0].Provider != store.ProviderCloud || quality[0].RanAt == 0 {
		t.Fatalf("QualityBench results: %+v", quality)
	}
	request(t, f, "POST", "/api/admin/benchmarks", `{"suite":"qualitybench","model":"other","score":71.5,"tasks":{"IFEval":71.5},"details":{"note":"by hand"}}`, nil, 201).Body.Close()
	media := readJSON[[]store.Benchmark](t, request(t, f, "POST", "/api/admin/benchmarks", `{"suite":"mediabench","model":"painter","setup":"2 cards",
		"score":7.5,"tasks":{"Realism":7},"metrics":{"seconds":3.9,"loadSeconds":6.3,"vramGib":15.05,"hostGib":3}}`, nil, 201))
	if listed := readJSON[httpapi.Benchmarks](t, request(t, f, "GET", "/api/admin/benchmarks?suite=mediabench", "", nil, 200)).Results; len(listed) != 1 ||
		listed[0].Setup != "2 cards" || *listed[0].Metrics.Seconds != 3.9 || *listed[0].Metrics.VRAMGiB != 15.05 || listed[0].ID != media[0].ID {
		t.Fatalf("MediaBench results: %+v", listed)
	}
	for _, bad := range []string{`{"suite":"other","model":"a","score":1}`, `{"suite":"betterbench","model":"a"}`, `{"suite":"betterbench","score":1}`,
		`{"betterbench_version":"0.9","env":{"model":"a"}}`, `{"unknown":1}`, `[`} {
		request(t, f, "POST", "/api/admin/benchmarks", bad, nil, 400).Body.Close()
	}
	listed := readJSON[httpapi.Benchmarks](t, request(t, f, "GET", "/api/admin/benchmarks?suite=qualitybench", "", nil, 200))
	if len(listed.Results) != 3 || len(listed.Runner.Installed) != 0 {
		t.Fatalf("listed: %+v", listed)
	}
	path := fmt.Sprintf("/api/admin/benchmarks/%d", speed[0].ID)
	details := readJSON[store.BenchmarkDetails](t, request(t, f, "GET", path, "", nil, 200))
	if !json.Valid(details.Details) || len(details.Details) < 100 {
		t.Fatalf("details: %s", details.Details)
	}
	request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	request(t, f, "DELETE", path, "", nil, 404).Body.Close()
	request(t, f, "POST", "/api/admin/benchmarks/run", `{"suite":"betterbench","model":"talker","quick":true}`, nil, 409).Body.Close()

	// Radiance and the gateway being away leaves Studio's own figures.
	if got := readJSON[httpapi.Performance](t, request(t, f, "GET", "/api/admin/performance", "", nil, 200)); got.Gateway != nil || got.Models == nil || got.Fleet == nil {
		t.Fatalf("performance: %+v", got)
	}
	if got := readJSON[[]httpapi.Card](t, request(t, f, "GET", "/api/admin/cards", "", nil, 200)); got == nil || len(got) != 0 {
		t.Fatalf("cards with Radiance away: %+v", got)
	}
	exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	for _, route := range [][2]string{{"GET", "/api/admin/cards"}, {"GET", "/api/admin/performance"}, {"GET", "/api/admin/benchmarks"}, {"POST", "/api/admin/benchmarks"},
		{"DELETE", path}, {"GET", path}, {"POST", "/api/admin/benchmarks/run"}, {"DELETE", "/api/admin/benchmarks/run"}} {
		request(t, f, route[0], route[1], "", nil, 403).Body.Close()
	}
}

func TestBenchmarkRunnerRecordsTheToolsResults(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("the fixture tool is a shell script")
	}
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	tool := filepath.Join(t.TempDir(), "betterbench")
	script := "#!/bin/sh\n[ \"$BETTERBENCH_API_KEY\" = key ] || exit 1\nwhile [ $# -gt 1 ]; do [ \"$1\" = --out ] && out=$2; shift; done\ncat > \"$out\" <<'END'\n" + betterBenchFile + "\nEND\n"
	if err := os.WriteFile(tool, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	runner := benchmark.NewRunner(t.Context(), f.db, nil, "http://radiance", "key", map[store.Suite]string{store.SuiteBetterBench: tool})
	if err := runner.Start(benchmark.Run{Suite: store.SuiteQualityBench, Model: "chat"}, "max"); err != benchmark.ErrNotInstalled {
		t.Fatalf("a missing tool: %v", err)
	}
	if err := runner.Start(benchmark.Run{Suite: store.SuiteBetterBench, Model: "chat"}, "max"); err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	results, err := f.db.Benchmarks(t.Context(), "", "chat")
	if status := runner.Status(); err != nil || len(results) != 1 || len(status.Runs) != 1 || status.Runs[0].Status != "done" {
		t.Fatalf("results %+v, status %+v, %v", results, status, err)
	}
}
