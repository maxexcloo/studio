// Package monitoring is how well Studio and what it runs on are doing, mostly for an administrator: diagnostics,
// usage, how fast models are, Radiance's cards, history and dashboard, benchmarks, connections, and Upkeep's pass
// over the gallery, as routes for the web app and as tools for Chat and MCP.
//
// This and activity look alike, as both show jobs and services. Here an administrator sees how well Radiance, its
// cards and Studio itself run, and what they cost; there people see how work they are waiting for is going, and
// change it. Changing how any of it is set up is appsettings'. The maintenance tool alone does more than this: it
// also holds services and lets models go on, whose routes are activity's, and restarts and updates Studio, whose
// routes are appsettings'.
package monitoring

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// API is the part of Studio's API for how it is doing.
type API struct {
	Agent *agent.Client
	// Assistant is nil where Studio has none, as in tests.
	Assistant *choosing.Assistant
	// Benchmarks is nil where Studio can't run them, as in tests.
	Benchmarks *benchmark.Runner
	DB         *store.Store
	Gallery    *gallery.Service
	Plugins    map[string]plugin.Contribution
	Radiance   *radiance.Client
	// Settings name the variables holding the connections' keys; nil where Studio runs without studio.yaml.
	Settings    *appsettings.Settings
	PluginNames []string
}

// Routes are Studio itself, Radiance, benchmarks, connections, then Upkeep. Radiance's dashboard is apart, as it
// isn't one route (RadianceProxy).
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/diagnostics", Handler: plugin.Handle(a.Diagnostics)},
		{Pattern: "GET /api/usage-statistics", Handler: plugin.Handle(a.Usage)},
		{Pattern: "GET /api/admin/cards", Handler: plugin.Handle(a.cards)},
		{Pattern: "GET /api/admin/performance", Handler: plugin.Handle(a.Performance)},
		{Pattern: "GET /api/admin/radiance/history", Handler: plugin.Handle(a.radianceHistory)},
		{Pattern: "GET /api/admin/benchmarks", Handler: plugin.Handle(a.ListBenchmarks)},
		{Pattern: "GET /api/admin/benchmarks/{id}", Handler: plugin.Handle(a.benchmarkDetails)},
		{Pattern: "POST /api/admin/benchmarks", Handler: plugin.Raw[benchmarkFile, []statistics.Benchmark]("json", a.addBenchmark)},
		{Pattern: "DELETE /api/admin/benchmarks/{id}", Handler: plugin.Handle(a.DeleteBenchmark)},
		{Pattern: "POST /api/admin/benchmarks/run", Handler: plugin.HandleStatus(http.StatusAccepted, a.RunBenchmark)},
		{Pattern: "DELETE /api/admin/benchmarks/run", Handler: plugin.Handle(a.StopBenchmark)},
		{Pattern: "GET /api/admin/connections", Handler: plugin.Handle(a.Connections)},
		{Pattern: "GET /api/admin/connections/health", Handler: plugin.Handle(a.connectionsHealth)},
		{Pattern: "GET /api/admin/gallery/descriptions", Handler: plugin.Handle(a.descriptions)},
		{Pattern: "POST /api/admin/gallery/descriptions", Handler: plugin.Handle(a.describe)},
		{Pattern: "GET /api/admin/assistant", Handler: plugin.Handle(a.assistantStatus)},
	}
}
