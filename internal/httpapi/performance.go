package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Performance is Administration › Performance's speeds: Studio's own samples, Radiance's fleet
// now and, where the Cloud plugin reads it, the chat gateway's traffic.
type Performance struct {
	Models []statistics.ModelPerformance `json:"models"`
	Fleet  []FleetPerformance            `json:"fleet"`
	// Gateway is nil unless plugins.cloud.chat.metrics-url is set.
	Gateway *GatewayPerformance `json:"gateway,omitempty"`
}

// FleetPerformance is how long a Radiance model's last load, park and return from parking took,
// and a resident chat model's live speeds.
type FleetPerformance struct {
	Model          string  `json:"model"`
	ModelName      string  `json:"modelName"`
	State          string  `json:"state"`
	LoadSeconds    float64 `json:"loadSeconds,omitempty"`
	ParkSeconds    float64 `json:"parkSeconds,omitempty"`
	RestoreSeconds float64 `json:"restoreSeconds,omitempty"`
	PrefillTPS     float64 `json:"prefillTps,omitempty"`
	DecodeTPS      float64 `json:"decodeTps,omitempty"`
}

// GatewayPerformance is the chat gateway's traffic since it started, from every client.
type GatewayPerformance struct {
	// Available is false while the gateway's metrics can't be read.
	Available bool             `json:"available"`
	Models    []plugin.Traffic `json:"models"`
}

func (a API) performance(ctx context.Context, account accounts.Account, in plugin.PeriodQuery) (Performance, error) {
	if err := core.Administrators(account); err != nil {
		return Performance{}, err
	}
	days := 30
	if in.Days == "7" {
		days = 7
	}
	models, err := a.DB.Statistics.Performance(ctx, days)
	if err != nil {
		return Performance{}, err
	}
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	for i := range models {
		models[i].ModelName = nameOf(models[i].Model)
	}
	out := Performance{Models: models}
	var wg sync.WaitGroup
	wg.Go(func() { out.Fleet = a.fleetPerformance(ctx) })
	if cloud := a.Plugins["cloud"].Cloud; cloud != nil && cloud.Traffic != nil {
		wg.Go(func() {
			traffic, err := cloud.Traffic(ctx)
			out.Gateway = &GatewayPerformance{Available: err == nil, Models: append([]plugin.Traffic{}, traffic...)}
		})
	}
	wg.Wait()
	for i := range out.Fleet {
		out.Fleet[i].ModelName = nameOf(out.Fleet[i].Model)
	}
	if out.Gateway != nil {
		for i := range out.Gateway.Models {
			out.Gateway.Models[i].ModelName = nameOf(out.Gateway.Models[i].Model)
		}
	}
	return out, nil
}

// fleetPerformance is empty while Radiance doesn't answer.
func (a API) fleetPerformance(ctx context.Context) []FleetPerformance {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	rows := []FleetPerformance{}
	fleet, err := a.Radiance.FleetLoad(ctx)
	if err != nil {
		return rows
	}
	for _, m := range fleet.Models {
		if !m.Adapter && (m.State == "resident" || m.LoadSeconds+m.ParkSeconds+m.RestoreSeconds > 0) {
			rows = append(rows, FleetPerformance{Model: m.ID, State: m.State, LoadSeconds: m.LoadSeconds,
				ParkSeconds: m.ParkSeconds, RestoreSeconds: m.RestoreSeconds})
		}
	}
	var wg sync.WaitGroup
	for i := range rows {
		if row := &rows[i]; row.State == "resident" {
			wg.Go(func() {
				// Only a text model has live speeds; the rest answer without them.
				if stats, err := a.Radiance.Stats(ctx, row.Model); err == nil {
					row.PrefillTPS, row.DecodeTPS = stats.PrefillTPS, stats.DecodeTPS
				}
			})
		}
	}
	wg.Wait()
	return rows
}

// Cards is Radiance's accelerators and how many requests wait for room on them, which belong to no
// one card until their model loads.
type Cards struct {
	Cards   []Card `json:"cards"`
	Waiting int    `json:"waiting,omitempty"`
}

// Card is one of Radiance's accelerators, its memory and the models holding memory on it or that
// Radiance is moving on or off the cards.
type Card struct {
	Card       int         `json:"card"`
	FreeBytes  int64       `json:"freeBytes"`
	TotalBytes int64       `json:"totalBytes,omitempty"`
	Models     []CardModel `json:"models,omitempty"`
}

// CardModel is what a model holds on one card, its state, such as resident or parked, and what
// Radiance is doing with it, such as restoring.
type CardModel struct {
	Model string `json:"model"`
	State string `json:"state"`
	Bytes int64  `json:"bytes,omitempty"`
	Doing string `json:"doing,omitempty"`
}

// cards answers each accelerator's memory and fleet wait pressure for Administration › Workers,
// empty while Radiance doesn't answer.
func (a API) cards(ctx context.Context, account accounts.Account, _ plugin.None) (Cards, error) {
	out := Cards{Cards: []Card{}}
	if err := core.Administrators(account); err != nil {
		return out, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if fleet, err := a.Radiance.FleetLoad(ctx); err == nil {
		for _, m := range fleet.Models {
			if m.Adapter {
				continue
			}
			if m.Waiting > 0 {
				out.Waiting += m.Waiting
			} else if m.State == "waiting" || m.WaitingFor != "" {
				out.Waiting++
			}
		}
		for _, c := range fleet.Cards {
			card := Card{Card: c.Card, FreeBytes: c.FreeBytes, TotalBytes: c.TotalBytes}
			for _, m := range fleet.Models {
				if held := m.VRAMByCard[strconv.Itoa(c.Card)]; held > 0 || m.Doing != "" {
					card.Models = append(card.Models, CardModel{m.ID, m.State, held, m.Doing})
				}
			}
			out.Cards = append(out.Cards, card)
		}
	}
	return out, nil
}

// Benchmarks is every stored result, newest first, with what the runner offers and is doing.
type Benchmarks struct {
	Results []statistics.Benchmark `json:"results"`
	Runner  benchmark.Status       `json:"runner"`
}

func (a API) listBenchmarks(ctx context.Context, account accounts.Account, in plugin.BenchmarkQuery) (Benchmarks, error) {
	if err := core.Administrators(account); err != nil {
		return Benchmarks{}, err
	}
	results, err := a.DB.Statistics.Benchmarks(ctx, statistics.Suite(in.Suite), in.Model)
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	for i := range results {
		results[i].ModelName = nameOf(results[i].Model)
	}
	return Benchmarks{results, a.benchmarkRuns(ctx)}, err
}

func (a API) benchmarkDetails(ctx context.Context, account accounts.Account, in plugin.BenchmarkID) (statistics.BenchmarkDetails, error) {
	if err := core.Administrators(account); err != nil {
		return statistics.BenchmarkDetails{}, err
	}
	result, err := a.DB.Statistics.BenchmarkByID(ctx, in.ID)
	if err != nil {
		return statistics.BenchmarkDetails{}, core.AdminError(err)
	}
	result.ModelName = modelnames.Namer(ctx, a.DB.Models)(result.Model)
	return result, nil
}

// benchmarkRuns is the runner's status with each run's model named.
func (a API) benchmarkRuns(ctx context.Context) benchmark.Status {
	status := a.Benchmarks.Status()
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	for i := range status.Runs {
		status.Runs[i].ModelName = nameOf(status.Runs[i].Model)
	}
	return status
}

// maxBenchmark bounds a results file; BetterBench records every request it made.
const maxBenchmark = 8 << 20

// benchmarkFile is a results file, whose own endpoint may have called its model and provider otherwise.
type benchmarkFile struct {
	Model    string `json:"-" query:"model"`
	Provider string `json:"-" query:"provider"`
	statistics.BenchmarkDetails
}

// addBenchmark takes a results file exactly as BetterBench, microBenchmark or QualityBench wrote it, or a result
// in Studio's own form, as MediaBench's are.
func (a API) addBenchmark(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	if !plugin.Respond(w, core.Administrators(account), "") {
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBenchmark))
	if err != nil {
		if _, large := errors.AsType[*http.MaxBytesError](err); large {
			plugin.Problem(w, http.StatusRequestEntityTooLarge, "Keep benchmark results under 8 MB")
		} else {
			plugin.Problem(w, http.StatusBadRequest, "Studio could not read these benchmark results")
		}
		return
	}
	results, known, err := benchmark.Parse(raw)
	if err != nil {
		plugin.Problem(w, http.StatusBadRequest, "Studio can't read these benchmark results")
		return
	}
	if !known {
		var form statistics.BenchmarkDetails
		body := json.NewDecoder(bytes.NewReader(raw))
		body.DisallowUnknownFields()
		if body.Decode(&form) != nil || !errors.Is(body.Decode(new(any)), io.EOF) {
			plugin.Problem(w, http.StatusBadRequest, "Invalid JSON request")
			return
		}
		results = []statistics.BenchmarkDetails{form}
	}
	for i := range results {
		b := &results[i]
		if model := r.URL.Query().Get("model"); model != "" {
			b.Model = model
		}
		if provider := r.URL.Query().Get("provider"); provider != "" {
			b.Provider = provenance.Provider(provider)
		}
		if b.Provider == "" {
			b.Provider = provenance.ProviderRadiance
			if modelnames.IsCloud(b.Model) {
				b.Provider = provenance.ProviderCloud
			}
		}
		b.Model = strings.TrimSpace(b.Model)
		if problem := invalidBenchmark(b.Benchmark); problem != "" {
			plugin.Problem(w, http.StatusBadRequest, problem)
			return
		}
	}
	saved := []statistics.Benchmark{}
	for _, b := range results {
		result, err := a.DB.Statistics.AddBenchmark(r.Context(), b)
		if !plugin.Respond(w, core.AdminError(err), "") {
			return
		}
		saved = append(saved, result)
	}
	plugin.JSON(w, http.StatusCreated, saved)
}

func invalidBenchmark(b statistics.Benchmark) string {
	switch {
	case b.Suite != statistics.SuiteBetterBench && b.Suite != statistics.SuiteMicroBenchmark && b.Suite != statistics.SuiteQualityBench && b.Suite != statistics.SuiteMediaBench:
		return "Name the suite: betterbench, mediabench, microbenchmark or qualitybench"
	case b.Model == "" || len(b.Model) > 200:
		return "Name the model in up to 200 characters"
	case len(b.Setup) > 200:
		return "Describe the setup in up to 200 characters"
	case b.Provider != provenance.ProviderRadiance && b.Provider != provenance.ProviderCloud:
		return "Name the provider: radiance or cloud"
	case b.Score == nil && len(b.Tasks) == 0 && b.Metrics == (statistics.BenchmarkMetrics{}):
		return "Give a score, task scores or metrics"
	}
	return ""
}

func (a API) deleteBenchmark(ctx context.Context, account accounts.Account, in plugin.BenchmarkID) (plugin.None, error) {
	if err := core.Administrators(account); err != nil {
		return plugin.None{}, err
	}
	return plugin.None{}, core.AdminError(a.DB.Statistics.DeleteBenchmark(ctx, in.ID))
}

// runBenchmark queues a suite against one of Radiance's chat models, or one of Studio's own media
// tests against one of its image or video models; without a suite, every installed one that runs the
// model, one after another while it is loaded.
func (a API) runBenchmark(ctx context.Context, account accounts.Account, form benchmark.Request) (benchmark.Status, error) {
	if err := core.Administrators(account); err != nil {
		return benchmark.Status{}, err
	}
	suites := a.Benchmarks.Status().Installed
	if form.Suite != "" {
		if !slices.Contains(suites, form.Suite) {
			return benchmark.Status{}, plugin.Refuse(http.StatusConflict, "This benchmark isn't installed where Studio runs")
		}
		suites = []statistics.Suite{form.Suite}
	}
	models, err := a.Radiance.Catalogue(ctx, a.DB.Models, account)
	if err != nil {
		return benchmark.Status{}, plugin.UpstreamError(err)
	}
	i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == form.Model })
	suites = slices.DeleteFunc(suites, func(suite statistics.Suite) bool {
		if i < 0 || modelnames.IsCloud(form.Model) {
			return true
		}
		can := models[i].Capabilities
		return suite.Media() && !can.Image && !can.Video || !suite.Media() && !can.Chat
	})
	if len(suites) == 0 {
		return benchmark.Status{}, plugin.Refuse(http.StatusBadRequest, "Choose one of Radiance's models this benchmark runs")
	}
	for _, suite := range suites {
		if a.Benchmarks.Start(benchmark.Run{Suite: suite, Model: form.Model, Quick: form.Quick}, account.Name) != nil {
			return benchmark.Status{}, plugin.Refuse(http.StatusConflict, "This benchmark isn't installed where Studio runs")
		}
	}
	return a.benchmarkRuns(ctx), nil
}

func (a API) stopBenchmark(_ context.Context, account accounts.Account, _ plugin.None) (plugin.None, error) {
	if err := core.Administrators(account); err != nil {
		return plugin.None{}, err
	}
	a.Benchmarks.Stop()
	return plugin.None{}, nil
}
