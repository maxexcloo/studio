package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

const qualityBenchFile = `{"schema_version":1,"qualitybench_version":"1.2","model":"talker","generated":"2026-12-01T10:00+11:00","env":{},
	"tasks":[{"id":"gsm8k","label":"GSM8K","off":{"k":8,"n":10,"acc":80},"on":{"k":9,"n":10,"acc":90}},
	{"id":"bfcl","label":"BFCL","off":{"k":6,"n":10,"acc":60}}]}`

func TestBenchmarksTakeToolFilesAndStudioResults(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	speed := apitest.ReadJSON[[]statistics.Benchmark](t, apitest.Request(t, f, "POST", "/api/admin/benchmarks", apitest.BetterBenchFile, nil, 201))
	if len(speed) != 1 || speed[0].Suite != statistics.SuiteBetterBench || speed[0].Provider != provenance.ProviderRadiance || *speed[0].Metrics.DecodeMedian != 50 ||
		*speed[0].Metrics.Prefill != 1000 || *speed[0].Metrics.TTFTMs != 200 || speed[0].RanAt != time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC).UnixMilli() {
		t.Fatalf("BetterBench result: %+v", speed)
	}
	quality := apitest.ReadJSON[[]statistics.Benchmark](t, apitest.Request(t, f, "POST", "/api/admin/benchmarks?model=cloud/talker", qualityBenchFile, nil, 201))
	if len(quality) != 2 || quality[0].Reasoning != "off" || *quality[0].Score != 70 || quality[1].Reasoning != "on" || *quality[1].Score != 90 ||
		quality[0].Tasks["GSM8K"] != 80 || quality[0].Provider != provenance.ProviderCloud || quality[0].RanAt == 0 {
		t.Fatalf("QualityBench results: %+v", quality)
	}
	apitest.Request(t, f, "POST", "/api/admin/benchmarks", `{"suite":"qualitybench","model":"other","score":71.5,"tasks":{"IFEval":71.5},"details":{"note":"by hand"}}`, nil, 201).Body.Close()
	media := apitest.ReadJSON[[]statistics.Benchmark](t, apitest.Request(t, f, "POST", "/api/admin/benchmarks", `{"suite":"mediabench","model":"painter","setup":"2 cards",
		"score":7.5,"tasks":{"Realism":7},"metrics":{"seconds":3.9,"loadSeconds":6.3,"vramGib":15.05,"hostGib":3}}`, nil, 201))
	if listed := apitest.ReadJSON[httpapi.Benchmarks](t, apitest.Request(t, f, "GET", "/api/admin/benchmarks?suite=mediabench", "", nil, 200)).Results; len(listed) != 1 ||
		listed[0].Setup != "2 cards" || *listed[0].Metrics.Seconds != 3.9 || *listed[0].Metrics.VRAMGiB != 15.05 || listed[0].ID != media[0].ID {
		t.Fatalf("MediaBench results: %+v", listed)
	}
	for _, bad := range []string{`{"suite":"other","model":"a","score":1}`, `{"suite":"betterbench","model":"a"}`, `{"suite":"betterbench","score":1}`,
		`{"betterbench_version":"0.9","env":{"model":"a"}}`, `{"unknown":1}`, `[`} {
		apitest.Request(t, f, "POST", "/api/admin/benchmarks", bad, nil, 400).Body.Close()
	}
	listed := apitest.ReadJSON[httpapi.Benchmarks](t, apitest.Request(t, f, "GET", "/api/admin/benchmarks?suite=qualitybench", "", nil, 200))
	if len(listed.Results) != 3 || len(listed.Runner.Installed) != 0 {
		t.Fatalf("listed: %+v", listed)
	}
	path := fmt.Sprintf("/api/admin/benchmarks/%d", speed[0].ID)
	detail := apitest.ReadJSON[statistics.BenchmarkDetails](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if detail.ID != speed[0].ID || detail.Model != speed[0].Model || len(detail.Details) == 0 {
		t.Fatalf("benchmark details: %+v", detail)
	}
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	apitest.Request(t, f, "GET", path, "", nil, 404).Body.Close()
	apitest.Request(t, f, "DELETE", path, "", nil, 404).Body.Close()
	apitest.Request(t, f, "POST", "/api/admin/benchmarks/run", `{"suite":"betterbench","model":"talker","quick":true}`, nil, 409).Body.Close()

	// Radiance and the gateway being away leaves Studio's own figures.
	if got := apitest.ReadJSON[httpapi.Performance](t, apitest.Request(t, f, "GET", "/api/admin/performance", "", nil, 200)); got.Gateway != nil || got.Models == nil || got.Fleet == nil {
		t.Fatalf("performance: %+v", got)
	}
	if got := apitest.ReadJSON[httpapi.Cards](t, apitest.Request(t, f, "GET", "/api/admin/cards", "", nil, 200)); got.Cards == nil || len(got.Cards) != 0 {
		t.Fatalf("cards with Radiance away: %+v", got)
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	for _, route := range [][2]string{{"GET", "/api/admin/cards"}, {"GET", "/api/admin/performance"}, {"GET", "/api/admin/benchmarks"}, {"GET", path}, {"POST", "/api/admin/benchmarks"},
		{"DELETE", path}, {"POST", "/api/admin/benchmarks/run"}, {"DELETE", "/api/admin/benchmarks/run"}} {
		apitest.Request(t, f, route[0], route[1], "{}", nil, 403).Body.Close()
	}
}

func TestBenchmarkRunnerRecordsTheToolsResults(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("the fixture tool is a shell script")
	}
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	runner := benchmark.NewRunner(t.Context(), f.DB, nil, "http://radiance", "key", map[statistics.Suite]string{statistics.SuiteBetterBench: "fixture-betterbench"})
	if err := runner.Start(benchmark.Run{Suite: statistics.SuiteQualityBench, Model: "chat"}, "max"); err != benchmark.ErrNotInstalled {
		t.Fatalf("a missing tool: %v", err)
	}
	if err := runner.Start(benchmark.Run{Suite: statistics.SuiteBetterBench, Model: "chat"}, "max"); err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	results, err := f.DB.Statistics.Benchmarks(t.Context(), "", "chat")
	if status := runner.Status(); err != nil || len(results) != 1 || len(status.Runs) != 1 || status.Runs[0].Status != "done" {
		t.Fatalf("results %+v, status %+v, %v", results, status, err)
	}
}

func TestCardsExposeTotalMemoryAndWaitPressure(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/admin/fleet" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"version":"1.0","models":[{"id":"qwen","state":"waiting","waiting":2,"waiting_for":"accelerator"},`+
			`{"id":"flux","state":"loading","doing":"restoring","vram_bytes_by_card":{"1":4096}},`+
			`{"id":"krea","state":"parked","vram_bytes_by_card":{"1":512}},`+
			`{"id":"qwen:lora","adapter":true,"state":"waiting","waiting":2}],`+
			`"cards":[{"card":0,"free_bytes":2147483648,"vram_bytes":34359738368},{"card":1,"free_bytes":17179869184}]}`)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	all := apitest.ReadJSON[httpapi.Cards](t, apitest.Request(t, f, "GET", "/api/admin/cards", "", nil, 200))
	got := all.Cards
	if all.Waiting != 2 || len(got) != 2 || got[0].TotalBytes != 34359738368 || got[0].FreeBytes != 2147483648 ||
		got[1].TotalBytes != 0 || got[1].FreeBytes != 17179869184 {
		t.Fatalf("cards: %+v", all)
	}
	// A model Radiance is moving is on each card's list, with what it holds there, and a parked one says so.
	if want := []httpapi.CardModel{{Model: "flux", State: "loading", Bytes: 4096, Doing: "restoring"}, {Model: "krea", State: "parked", Bytes: 512}}; len(got[0].Models) != 1 ||
		got[0].Models[0].Bytes != 0 || !slices.Equal(got[1].Models, want) {
		t.Fatalf("models on the cards: %+v", got)
	}
}

// Without a suite, a run queues every installed benchmark that takes the model and no other.
func TestRunAllBenchmarksQueuesWhatFitsTheModel(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	client := radiance.New(upstream.URL, "")
	runner := benchmark.NewRunner(t.Context(), f.DB, client, upstream.URL, "", nil)
	t.Cleanup(runner.Wait)
	t.Cleanup(runner.Stop)
	api := httpapi.API{DB: f.DB, Radiance: client, Benchmarks: runner}
	run := func(model string) (benchmark.Status, error) {
		got, err := api.Admin().RunBenchmark(t.Context(), accounts.Account{ID: 1, Role: accounts.Administrator, Access: accounts.Access{AllModels: true}}, benchmark.Request{Model: model, Quick: true})
		status, _ := got.(benchmark.Status)
		return status, err
	}
	status, err := run(radiancefake.ImageModel)
	if err != nil || len(status.Runs) != 2 || status.Runs[0].Suite == status.Runs[1].Suite {
		t.Fatalf("an image model's runs: %+v, %v", status.Runs, err)
	}
	// No text benchmark is installed here, so a text model has nothing to run.
	if _, err := run(radiancefake.ChatModel); err == nil {
		t.Fatal("a text model ran a media benchmark")
	}
}

func TestServicesStatusCountsParkedModels(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"data":[{"id":"a","state":"parked","capabilities":{"image_generation":true}},{"id":"b","state":"resident","capabilities":{"image_generation":true}}]}`)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	rows := apitest.ReadJSON[[]struct{ Models, Resident, Parked int }](t, apitest.Request(t, f, "GET", "/api/services/status", "", nil, 200))
	if rows[0].Models != 2 || rows[0].Resident != 1 || rows[0].Parked != 1 {
		t.Fatalf("images: %+v", rows[0])
	}
}
