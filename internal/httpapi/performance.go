package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Performance is Administration › Performance's speeds: Studio's own samples, Radiance's fleet
// now and, where the Cloud plugin reads it, the chat gateway's traffic.
type Performance struct {
	Models []store.ModelPerformance `json:"models"`
	Fleet  []FleetPerformance       `json:"fleet"`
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

// administrator answers whether the session is an administrator's, refusing it when not.
func administrator(w http.ResponseWriter, session auth.Session) bool {
	return session.Account.Role == store.Administrator || adminResult(w, store.ErrForbidden)
}

func (a API) performance(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	days := 30
	if r.URL.Query().Get("days") == "7" {
		days = 7
	}
	models, err := a.DB.Performance(r.Context(), days)
	if !adminResult(w, err) {
		return
	}
	nameOf := radiance.ModelNamer(r.Context(), a.DB)
	for i := range models {
		models[i].ModelName = nameOf(models[i].Model)
	}
	out := Performance{Models: models}
	var wg sync.WaitGroup
	wg.Go(func() { out.Fleet = a.fleetPerformance(r.Context()) })
	if cloud := a.Plugins["cloud"].Cloud; cloud != nil && cloud.Traffic != nil {
		wg.Go(func() {
			traffic, err := cloud.Traffic(r.Context())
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
	plugin.JSON(w, http.StatusOK, out)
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

// Card is one of Radiance's accelerators, its memory and whether requests are waiting for room.
type Card struct {
	Card       int   `json:"card"`
	FreeBytes  int64 `json:"freeBytes"`
	TotalBytes int64 `json:"totalBytes,omitempty"`
	Waiting    int   `json:"waiting,omitempty"`
}

// cards answers each accelerator's memory and fleet wait pressure for Administration › Workers,
// empty while Radiance doesn't answer.
func (a API) cards(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	cards := []Card{}
	if fleet, err := a.Radiance.FleetLoad(ctx); err == nil {
		waiting := 0
		for _, m := range fleet.Models {
			if m.Adapter {
				continue
			}
			if m.Waiting > 0 {
				waiting += m.Waiting
			} else if m.State == "waiting" || m.WaitingFor != "" {
				waiting++
			}
		}
		for _, c := range fleet.Cards {
			cards = append(cards, Card{Card: c.Card, FreeBytes: c.FreeBytes, TotalBytes: c.TotalBytes, Waiting: waiting})
		}
	}
	plugin.JSON(w, http.StatusOK, cards)
}

// Benchmarks is every stored result, newest first, with what the runner offers and is doing.
type Benchmarks struct {
	Results []store.Benchmark `json:"results"`
	Runner  benchmark.Status  `json:"runner"`
}

func (a API) listBenchmarks(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	results, err := a.DB.Benchmarks(r.Context(), store.Suite(r.URL.Query().Get("suite")), r.URL.Query().Get("model"))
	if adminResult(w, err) {
		nameOf := radiance.ModelNamer(r.Context(), a.DB)
		for i := range results {
			results[i].ModelName = nameOf(results[i].Model)
		}
		status := a.Benchmarks.Status()
		for i := range status.Runs {
			status.Runs[i].ModelName = nameOf(status.Runs[i].Model)
		}
		plugin.JSON(w, http.StatusOK, Benchmarks{results, status})
	}
}

func (a API) benchmarkDetails(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	id, ok := plugin.PathID(w, r, "id", "benchmark")
	if !ok {
		return
	}
	result, err := a.DB.BenchmarkByID(r.Context(), id)
	if adminResult(w, err) {
		result.ModelName = radiance.ModelNamer(r.Context(), a.DB)(result.Model)
		plugin.JSON(w, http.StatusOK, result)
	}
}

// benchmarkRuns is the runner's status with each run's model named.
func (a API) benchmarkRuns(ctx context.Context) benchmark.Status {
	status := a.Benchmarks.Status()
	nameOf := radiance.ModelNamer(ctx, a.DB)
	for i := range status.Runs {
		status.Runs[i].ModelName = nameOf(status.Runs[i].Model)
	}
	return status
}

// maxBenchmark bounds a results file; BetterBench records every request it made.
const maxBenchmark = 8 << 20

// addBenchmark takes a results file exactly as BetterBench, microBenchmark or QualityBench wrote it, or a result
// in Studio's own form, as MediaBench's are. ?model= and ?provider= name what a file's own endpoint called otherwise.
func (a API) addBenchmark(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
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
		var form store.BenchmarkDetails
		body := json.NewDecoder(bytes.NewReader(raw))
		body.DisallowUnknownFields()
		if body.Decode(&form) != nil || !errors.Is(body.Decode(new(any)), io.EOF) {
			plugin.Problem(w, http.StatusBadRequest, "Invalid JSON request")
			return
		}
		results = []store.BenchmarkDetails{form}
	}
	for i := range results {
		b := &results[i]
		if model := r.URL.Query().Get("model"); model != "" {
			b.Model = model
		}
		if provider := r.URL.Query().Get("provider"); provider != "" {
			b.Provider = store.Provider(provider)
		}
		if b.Provider == "" {
			b.Provider = store.ProviderRadiance
			if radiance.CloudModel(b.Model) {
				b.Provider = store.ProviderCloud
			}
		}
		b.Model = strings.TrimSpace(b.Model)
		if problem := invalidBenchmark(b.Benchmark); problem != "" {
			plugin.Problem(w, http.StatusBadRequest, problem)
			return
		}
	}
	saved := []store.Benchmark{}
	for _, b := range results {
		result, err := a.DB.AddBenchmark(r.Context(), b)
		if !adminResult(w, err) {
			return
		}
		saved = append(saved, result)
	}
	plugin.JSON(w, http.StatusCreated, saved)
}

func invalidBenchmark(b store.Benchmark) string {
	switch {
	case b.Suite != store.SuiteBetterBench && b.Suite != store.SuiteMicroBenchmark && b.Suite != store.SuiteQualityBench && b.Suite != store.SuiteMediaBench:
		return "Name the suite: betterbench, mediabench, microbenchmark or qualitybench"
	case b.Model == "" || len(b.Model) > 200:
		return "Name the model in up to 200 characters"
	case len(b.Setup) > 200:
		return "Describe the setup in up to 200 characters"
	case b.Provider != store.ProviderRadiance && b.Provider != store.ProviderCloud:
		return "Name the provider: radiance or cloud"
	case b.Score == nil && len(b.Tasks) == 0 && b.Metrics == (store.BenchmarkMetrics{}):
		return "Give a score, task scores or metrics"
	}
	return ""
}

func (a API) deleteBenchmark(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	id, ok := plugin.PathID(w, r, "id", "benchmark")
	if !ok {
		return
	}
	if adminResult(w, a.DB.DeleteBenchmark(r.Context(), id)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

// runBenchmark queues a suite against one of Radiance's chat models, or one of Studio's own media
// tests against one of its image or video models.
func (a API) runBenchmark(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	var form benchmark.Run
	if !plugin.Decode(w, r, &form) {
		return
	}
	if !slices.Contains(a.Benchmarks.Status().Installed, form.Suite) {
		plugin.Problem(w, http.StatusConflict, "This benchmark isn't installed where Studio runs")
		return
	}
	models, err := a.Radiance.Catalogue(r.Context(), a.DB, session.Account)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == form.Model })
	switch media := form.Suite.Media(); {
	case i < 0 || radiance.CloudModel(form.Model), media && !models[i].Capabilities.Image && !models[i].Capabilities.Video, !media && !models[i].Capabilities.Chat:
		plugin.Problem(w, http.StatusBadRequest, "Choose one of Radiance's models this benchmark runs")
	case a.Benchmarks.Start(form, session.Account.Name) != nil:
		plugin.Problem(w, http.StatusConflict, "This benchmark isn't installed where Studio runs")
	default:
		plugin.JSON(w, http.StatusAccepted, a.benchmarkRuns(r.Context()))
	}
}

func (a API) stopBenchmark(w http.ResponseWriter, _ *http.Request, session auth.Session) {
	if administrator(w, session) {
		a.Benchmarks.Stop()
		w.WriteHeader(http.StatusNoContent)
	}
}
