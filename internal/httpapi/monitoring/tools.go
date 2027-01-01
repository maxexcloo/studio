package monitoring

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/tools"
)

type services struct{ plugin.Services }

// Tools are monitoring's tools, built on the services plugins get.
func Tools(on plugin.Services) map[string]plugin.Tool {
	s := services{on}
	hasBenchmarks := tools.Admin(s.Services).Benchmarks != nil
	hasUpdater := tools.Admin(s.Services).CheckUpdate != nil
	connectionsDesc := "connections checks Radiance and connections"
	if s.On("cloud") {
		connectionsDesc = "connections checks Radiance, cloud and connections"
	}
	actionDesc := "status (default): service health, fleet state, Upkeep (what waits, last and next runs), unfinished/failed/paused work; usage/performance: per-model stats (performance: retryRate is the share of a text job's calls that took a second try, reasons why its model was chosen); " + connectionsDesc + "; pause_service/resume_service/stop_service: control a Radiance service; resume_model: unpause a model; describe_gallery: run Upkeep's waiting work now, before Dream's; restart: restart Studio"
	modelDesc := "resume_model: paused model"
	benchProps := ""
	readParts := []string{"health", "Upkeep", "usage", "performance", "connections", "unfinished work"}
	actParts := []string{"pause, resume or stop a Radiance service", "resume a paused model", "catch up on Upkeep", "restart Studio"}
	if hasBenchmarks {
		actionDesc += "; benchmarks/run_benchmark/stop_benchmark: read, queue or stop benchmarks; a run's result comes once it ends, in benchmarks and Administration › Performance"
		modelDesc += "; run_benchmark/benchmarks: target model"
		benchProps = `
"suite":{` + plugin.Enum(append([]statistics.Suite{"all"}, statistics.Suite("").Choices()...)...) + `,"description":"run_benchmark/benchmarks: benchmark suite, or all."},
"quick":{"type":"boolean","description":"run_benchmark: run short form."},`
		readParts = append(readParts, "benchmarks")
		actParts = append(actParts, "run or stop a benchmark")
	}
	if hasUpdater {
		actionDesc += "; check_update/update: check or install a standalone release update"
		actParts = append(actParts, "check for or install a standalone update")
	}
	joinDesc := func(items []string, conj string) string {
		return strings.Join(items[:len(items)-1], ", ") + " " + conj + " " + items[len(items)-1]
	}
	maintDesc := "Read Studio's " + joinDesc(readParts, "and") + ", or, only when asked, " + joinDesc(actParts, "or") + "."
	out := map[string]plugin.Tool{
		"maintenance": {Title: "Maintenance", Admin: true, Mutates: true, Asks: tools.AsksFor("restart", "stop_service", "update"), Call: s.maintenance, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(s.maintenanceActions()...)+`,"description":"`+actionDesc+`."},
"service":{"enum":["image","video"],"description":"The service, by the kind it makes."},
"model":{"type":"string","description":"`+modelDesc+`."},`+benchProps+`
"days":{"type":"integer","minimum":1,"maximum":90,"description":"usage and performance: how many days back; performance takes 7 or 30, defaulting to 30."},
"account":{"type":"integer","description":"usage: only this account."}`, ""),
			Description: maintDesc},
	}
	if hasBenchmarks {
		out["delete_benchmark"] = plugin.Tool{Title: "Delete Benchmark", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.deleteBenchmark,
			InputSchema: plugin.Schema(`"id":{"type":"integer","description":"The result's ID, from maintenance benchmarks."}`, `"id"`),
			Description: "Delete a benchmark result for good. Only when the user asks."}
	}
	return out
}

func (s services) maintenanceActions() []string {
	actions := []string{"status", "usage", "performance", "connections", "pause_service", "resume_service", "stop_service", "resume_model", "describe_gallery", "restart"}
	if tools.Admin(s.Services).Benchmarks != nil {
		actions = append(actions, "benchmarks", "run_benchmark", "stop_benchmark")
	}
	if tools.Admin(s.Services).CheckUpdate != nil {
		actions = append(actions, "check_update", "update")
	}
	return actions
}

func (s services) maintenance(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action  string `json:"action"`
		Service string `json:"service"`
		Model   string `json:"model"`
		Suite   string `json:"suite"`
		Quick   bool   `json:"quick"`
		Days    int    `json:"days"`
		Account int64  `json:"account"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var query plugin.UsageQuery
	if args.Days > 0 {
		query.Days = strconv.Itoa(args.Days)
	}
	if args.Account > 0 {
		query.Owner = strconv.FormatInt(args.Account, 10)
	}
	switch args.Action {
	case "", "status":
	case "usage":
		return tools.Read(ctx, tools.Admin(s.Services).Usage, a, query)
	case "performance":
		return tools.Read(ctx, tools.Admin(s.Services).Performance, a, query.PeriodQuery)
	case "connections":
		list, err := tools.Read(ctx, tools.Admin(s.Services).Connections, a, plugin.None{})
		if err != nil {
			return nil, err
		}
		health, err := tools.Read(ctx, tools.Admin(s.Services).ConnectionHealth, a, plugin.None{})
		return map[string]any{"connections": list, "health": health}, err
	case "pause_service", "resume_service", "stop_service":
		if args.Service != "image" && args.Service != "video" {
			return nil, tools.Invalid("choose the image or video service")
		}
		if args.Action == "stop_service" {
			return s.Queue.StopService(ctx, args.Service)
		}
		paused := args.Action == "pause_service"
		return map[string]bool{"paused": paused}, s.Queue.PauseService(ctx, args.Service, paused)
	case "resume_model":
		if err := s.Queue.ResumeModel(ctx, args.Model); err != nil {
			return nil, err
		}
		return map[string]any{"paused": s.Queue.Paused()}, nil
	case "restart":
		if tools.Admin(s.Services).Restart == nil {
			return nil, plugin.ToolError{Message: "Studio can't restart itself here"}
		}
		return tools.Admin(s.Services).Restart(ctx, a, plugin.None{})
	case "check_update":
		if tools.Admin(s.Services).CheckUpdate == nil {
			return nil, plugin.ToolError{Message: "Updates are only available for standalone binaries"}
		}
		return tools.Admin(s.Services).CheckUpdate(ctx, a, plugin.None{})
	case "update":
		if tools.Admin(s.Services).ApplyUpdate == nil {
			return nil, plugin.ToolError{Message: "Updates are only available for standalone binaries"}
		}
		return tools.Admin(s.Services).ApplyUpdate(ctx, a, plugin.None{})
	case "benchmarks", "run_benchmark", "stop_benchmark":
		return s.benchmarks(ctx, a, args.Action, args.Suite, args.Model, args.Quick)
	case "describe_gallery":
		if !s.Gallery.Configured() {
			return nil, plugin.ToolError{Message: "Gallery descriptions need a vision or embedding model"}
		}
		return s.Gallery.CatchUp(ctx)
	default:
		return nil, plugin.Choose(s.maintenanceActions())
	}
	versions, err := s.Store.SchemaVersions(ctx)
	if err != nil {
		return nil, err
	}
	unfinished, err := s.Store.Jobs.UnfinishedCount(ctx)
	if err != nil {
		return nil, err
	}
	failed, err := s.Store.Jobs.FailedCounts(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	services, err := tools.Read(ctx, tools.Admin(s.Services).Status, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	health, err := tools.Read(ctx, tools.Admin(s.Services).Health, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	status := map[string]any{"services": services, "health": health, "schema": versions, "unfinished": unfinished, "failedByAccount": failed, "pausedModels": s.Queue.Paused()}
	if s.Gallery.Configured() {
		if status["upkeep"], err = s.Gallery.Status(ctx); err != nil {
			return nil, err
		}
	}
	if tools.Admin(s.Services).UpdateStatus != nil {
		update, err := tools.Read(ctx, tools.Admin(s.Services).UpdateStatus, a, plugin.None{})
		if err != nil {
			return nil, err
		}
		status["update"] = update
	}
	return status, nil
}

// benchmarks reads, queues or stops benchmark runs, as Administration › Performance does.
func (s services) benchmarks(ctx context.Context, a accounts.Account, action, suite, model string, quick bool) (any, error) {
	admin := tools.Admin(s.Services)
	if admin.Benchmarks == nil {
		return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
	}
	switch action {
	case "run_benchmark":
		if admin.RunBenchmark == nil {
			return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
		}
		if suite == "" {
			return nil, tools.Invalid("choose a suite, or all")
		}
		return admin.RunBenchmark(ctx, a, benchmark.Request{Suite: statistics.Suite(allSuites(suite)), Model: model, Quick: quick})
	case "stop_benchmark":
		if admin.StopBenchmark == nil {
			return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
		}
		return admin.StopBenchmark(ctx, a, plugin.None{})
	}
	return admin.Benchmarks(ctx, a, plugin.BenchmarkQuery{Suite: allSuites(suite), Model: model})
}

// allSuites is a tool's suite as the routes take it, which name none for all.
func allSuites(suite string) string {
	if suite == "all" {
		return ""
	}
	return suite
}

func (s services) deleteBenchmark(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID int64 `json:"id"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if tools.Admin(s.Services).DeleteBenchmark == nil {
		return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
	}
	return tools.Admin(s.Services).DeleteBenchmark(ctx, a, plugin.BenchmarkID{ID: args.ID})
}
