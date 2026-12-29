package tools

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/plugin"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (s services) workSchema() string {
	return `"imageModel":{"type":"string","description":"Default image model ID, or fast or quality; empty leaves the choice to the client."},
"imageModelFast":{"type":"string","description":"Image model ID that fast comes to; empty leaves it to Studio."},
"imageModelQuality":{"type":"string","description":"Image model ID that quality comes to; empty leaves it to Studio."},
"videoModel":{"type":"string","description":"Default video model ID, or fast or quality."},
"videoModelFast":{"type":"string","description":"Video model ID that fast comes to; empty leaves it to Studio."},
"videoModelQuality":{"type":"string","description":"Video model ID that quality comes to; empty leaves it to Studio."},
"textModel":{"type":"string","description":"Default text model ID, or the ID chat_presets gives a preset offered to everyone, for new chats and prompt writing."},
"imageModelUncensored":{"type":"string","description":"Default uncensored image model ID, or fast or quality, tried before imageModel. This and the other uncensored ones reach only accounts allowed uncensored models; empty leaves the standard one."},
"imageModelFastUncensored":{"type":"string","description":"Uncensored image model ID that fast comes to first."},
"imageModelQualityUncensored":{"type":"string","description":"Uncensored image model ID that quality comes to first."},
"videoModelUncensored":{"type":"string","description":"Default uncensored video model ID, or fast or quality, tried before videoModel."},
"videoModelFastUncensored":{"type":"string","description":"Uncensored video model ID that fast comes to first."},
"videoModelQualityUncensored":{"type":"string","description":"Uncensored video model ID that quality comes to first."},
"textModelUncensored":{"type":"string","description":"Default uncensored text model ID, or the ID of a preset offered to everyone, tried before textModel."},
"imageCount":{"type":"integer","minimum":0,"maximum":` + strconv.Itoa(store.MaxImageCount) + `,"description":"Starting image count; 0 means one."},
"videoSeconds":{"type":"integer","minimum":0,"maximum":` + strconv.Itoa(store.MaxVideoSeconds) + `,"description":"Starting video length; 0 keeps each model's own."}`
}

func (s services) maintenanceActions() []string {
	actions := []string{"status", "usage", "performance", "connections", "pause_service", "resume_service", "stop_service", "resume_model", "describe_gallery", "restart"}
	if s.admin().Benchmarks != nil {
		actions = append(actions, "benchmarks", "run_benchmark", "stop_benchmark")
	}
	if s.admin().CheckUpdate != nil {
		actions = append(actions, "check_update", "update")
	}
	return actions
}

func (s services) adminTools() map[string]plugin.Tool {
	hasBenchmarks := s.admin().Benchmarks != nil
	hasUpdater := s.admin().CheckUpdate != nil
	connectionsDesc := "connections checks Radiance and connections"
	if s.enabled("cloud") {
		connectionsDesc = "connections checks Radiance, cloud and connections"
	}
	actionDesc := "status (default): service health, fleet state, Upkeep (what waits, last and next runs), unfinished/failed/paused work; usage/performance: per-model stats (performance: retryRate is the share of a text job's calls that took a second try, reasons why its model was chosen); " + connectionsDesc + "; pause_service/resume_service/stop_service: control a Radiance service; resume_model: unpause a model; describe_gallery: run Upkeep's waiting work now, before Dream's; restart: restart Studio"
	modelDesc := "resume_model: paused model"
	benchProps := ""
	readParts := []string{"health", "Upkeep", "usage", "performance", "connections", "unfinished work"}
	actParts := []string{"pause, resume or stop a Radiance service", "resume a paused model", "catch up on Upkeep", "restart Studio"}
	if hasBenchmarks {
		actionDesc += "; benchmarks/run_benchmark/stop_benchmark: read, queue or stop benchmarks"
		modelDesc += "; run_benchmark/benchmarks: target model"
		benchProps = `
"suite":{` + plugin.Enum(append([]store.Suite{"all"}, store.Suite("").Choices()...)...) + `,"description":"run_benchmark/benchmarks: benchmark suite, or all."},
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
		"maintenance": {Title: "Maintenance", Admin: true, Mutates: true, Asks: asksFor("restart", "stop_service", "update"), Call: s.maintenance, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(s.maintenanceActions()...)+`,"description":"`+actionDesc+`."},
"service":{"enum":["image","video"],"description":"The service, by the kind it makes."},
"model":{"type":"string","description":"`+modelDesc+`."},`+benchProps+`
"days":{"type":"integer","minimum":1,"maximum":90,"description":"usage and performance: how many days back; performance takes 7 or 30, defaulting to 30."},
"account":{"type":"integer","description":"usage: only this account."}`, ""),
			Description: maintDesc},
		"unfinished_items": {Title: "Unfinished Items", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.unfinishedItems,
			InputSchema: plugin.Schema(`"action":{"enum":["list","stop","retry","clear"],"description":"list every account's unfinished, failed and stopped jobs; stop ends unfinished ones; retry runs failed or stopped ones again; clear takes those out of the queue, every one when ids are left out. Defaults to list."},
"ids":{"type":"array","items":{"type":"integer"},"maxItems":500,"description":"Job IDs from list to act on."},
"account":{"type":"integer","description":"clear without ids: only this account's."}`, ""),
			Description: "List, stop, retry or clear any account's unfinished, failed and stopped work. Act only when the user asks."},
		"settings": {Title: "Settings", Admin: true, Call: s.settings, InputSchema: plugin.Schema("", ""),
			Description: "Read Studio's defaults (each kind's default model and the starting video length) and Administration's settings: each setting's key, value, source (env, file, app or default, empty while unset), envVar, what runs while it is unset, the environment variable an off plugin still needs (missing) and whether it waits on a restart."},
		"set_settings": {Title: "Change Settings", Admin: true, Mutates: true, Asks: asksForSettings, Call: s.setSettings, InputSchema: plugin.Schema(s.workSchema()+`,
"version":{"type":"integer","minimum":0,"description":"The version settings returned; needed to change the defaults above."},
"app":{"type":"object","description":"Administration's values by key, as settings lists them; null clears one. A setting from an environment variable or read-only studio.yaml can't change."}`, ""),
			Description: "Change Studio's defaults or Administration's settings for everyone. Read settings first; fields not given keep their value. A changed setting marked restart applies once maintenance restarts Studio, which waits for the user to ask."},
	}
	if hasBenchmarks {
		out["delete_benchmark"] = plugin.Tool{Title: "Delete Benchmark", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.deleteBenchmark,
			InputSchema: plugin.Schema(`"id":{"type":"integer","description":"The result's ID, from maintenance benchmarks."}`, `"id"`),
			Description: "Delete a benchmark result for good. Only when the user asks."}
	}
	return out
}

// asksFor holds a tool's calls whose action is one of these until the person allows them.
func asksFor(actions ...string) func(json.RawMessage) bool {
	return func(raw json.RawMessage) bool {
		var args struct {
			Action string `json:"action"`
		}
		return json.Unmarshal(raw, &args) == nil && slices.Contains(actions, args.Action)
	}
}

// asksForSettings holds a change to where Studio sends things or to which plugins run until the
// person allows it.
func asksForSettings(raw json.RawMessage) bool {
	var args struct {
		App map[string]json.RawMessage `json:"app"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return true
	}
	for key := range args.App {
		if strings.HasSuffix(key, "url") || strings.HasSuffix(key, "hosts") || key == "models.embedding" || strings.HasPrefix(key, "plugins.") && strings.HasSuffix(key, ".enabled") {
			return true
		}
	}
	return false
}

func (s services) maintenance(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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
		return read(ctx, s.admin().Usage, a, query)
	case "performance":
		return read(ctx, s.admin().Performance, a, query.PeriodQuery)
	case "connections":
		list, err := read(ctx, s.admin().Connections, a, plugin.None{})
		if err != nil {
			return nil, err
		}
		health, err := read(ctx, s.admin().ConnectionHealth, a, plugin.None{})
		return map[string]any{"connections": list, "health": health}, err
	case "pause_service", "resume_service", "stop_service":
		if args.Service != "image" && args.Service != "video" {
			return nil, invalid("choose the image or video service")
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
		if s.admin().Restart == nil {
			return nil, plugin.ToolError{Message: "Studio can't restart itself here"}
		}
		return s.admin().Restart(ctx, a, plugin.None{})
	case "check_update":
		if s.admin().CheckUpdate == nil {
			return nil, plugin.ToolError{Message: "Updates are only available for standalone binaries"}
		}
		return s.admin().CheckUpdate(ctx, a, plugin.None{})
	case "update":
		if s.admin().ApplyUpdate == nil {
			return nil, plugin.ToolError{Message: "Updates are only available for standalone binaries"}
		}
		return s.admin().ApplyUpdate(ctx, a, plugin.None{})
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
	unfinished, err := s.Store.UnfinishedCount(ctx)
	if err != nil {
		return nil, err
	}
	failed, err := s.Store.FailedCounts(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	services, err := read(ctx, s.admin().Status, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	health, err := read(ctx, s.admin().Health, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	status := map[string]any{"services": services, "health": health, "schema": versions, "unfinished": unfinished, "failedByAccount": failed, "pausedModels": s.Queue.Paused()}
	if s.Gallery.Configured() {
		if status["upkeep"], err = s.Gallery.Status(ctx); err != nil {
			return nil, err
		}
	}
	if s.admin().UpdateStatus != nil {
		update, err := read(ctx, s.admin().UpdateStatus, a, plugin.None{})
		if err != nil {
			return nil, err
		}
		status["update"] = update
	}
	return status, nil
}

func (s services) unfinishedItems(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action  string  `json:"action"`
		IDs     []int64 `json:"ids"`
		Account *int64  `json:"account"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch {
	case args.Action == "" || args.Action == "list":
		return s.Store.OpenJobs(ctx, a.ID)
	case args.Action == "clear" && len(args.IDs) == 0:
		cleared, err := s.Store.ClearFailed(ctx, a.ID, args.Account)
		for account, n := range cleared {
			store.QueueCleared.Publish(s.Publish, account, store.Cleared{Cleared: n})
		}
		return map[string]any{"clearedByAccount": cleared}, err
	}
	jobs, err := s.Queue.Maintain(ctx, a.ID, args.Action, args.IDs)
	if errors.Is(err, queue.ErrMaintainAction) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	return jobs, err
}

func (s services) settings(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if err := plugin.Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	work, version, err := s.Store.Work(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"publicUrl": s.PublicURL, "work": a.ShownWork(work), "version": version}
	if s.admin().Settings != nil {
		listed, err := s.admin().Settings(ctx, a, plugin.None{})
		if err != nil {
			return nil, err
		}
		out["app"] = s.shownSettings(listed, nil)
	}
	return out, nil
}

// read asks for one of Studio's own readings, answering nothing where the server built none.
func read[In any](ctx context.Context, call plugin.Call[In, any], a store.Account, in In) (any, error) {
	if call == nil {
		return nil, nil
	}
	return call(ctx, a, in)
}

// admin is Studio's Administration actions, none where the server built none.
func (s services) admin() plugin.Admin {
	if s.Admin == nil {
		return plugin.Admin{}
	}
	return *s.Admin
}

// shownSettings is the app settings Administration shows, a plugin's switch, the settings of plugins that run, and those an off plugin can't start without,
// leaving out what needs a plugin that is off. Given keys, it keeps only those.
func (s services) shownSettings(listed []plugin.AppSetting, keys []string) []plugin.AppSetting {
	out := []plugin.AppSetting{}
	for _, row := range listed {
		parts := strings.Split(row.Key, ".")
		switch {
		case keys != nil && !slices.Contains(keys, row.Key):
		case len(parts) == 3 && parts[0] == "plugins" && parts[2] == "enabled":
			out = append(out, row)
		case len(parts) > 1 && parts[0] == "plugins" && !s.enabled(parts[1]) && !row.Required:
		case row.Needs != "" && !s.enabled(row.Needs):
		default:
			out = append(out, row)
		}
	}
	return out
}

func (s services) setSettings(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		store.WorkDefaults
		Version *int64                     `json:"version"`
		App     map[string]json.RawMessage `json:"app"`
	}
	var err error
	if args.WorkDefaults, _, err = s.Store.Work(ctx); err != nil {
		return nil, err
	}
	args.WorkDefaults = a.ShownWork(args.WorkDefaults)
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var given map[string]json.RawMessage
	if err := json.Unmarshal(raw, &given); err != nil {
		return nil, err
	}
	delete(given, "app")
	delete(given, "version")
	out := map[string]any{}
	if len(given) > 0 || args.Version != nil {
		if out["work"], err = s.saveWork(ctx, a, args.WorkDefaults, args.Version); err != nil {
			return nil, err
		}
	}
	if len(args.App) > 0 {
		if out["app"], err = s.saveApp(ctx, a, args.App); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, invalid("give the defaults to change, with the version, or app settings")
	}
	return out, nil
}

func (s services) saveWork(ctx context.Context, a store.Account, work store.WorkDefaults, version *int64) (store.SavedWork, error) {
	if version == nil {
		return store.SavedWork{}, plugin.ToolError{Message: "Pass the version settings returned"}
	}
	if !work.Valid() || !work.Shared() {
		return store.SavedWork{}, plugin.ToolError{Message: store.ErrWorkDefaults.Error()}
	}
	err := s.Store.SaveWork(ctx, a, work, version)
	if errors.Is(err, store.ErrStale) {
		return store.SavedWork{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return store.SavedWork{}, err
	}
	var saved store.SavedWork
	if saved.Work, saved.Version, err = s.Store.Work(ctx); err != nil {
		return store.SavedWork{}, err
	}
	if err := s.Store.PublishWork(ctx, s.Publish, saved); err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	saved.Work = a.ShownWork(saved.Work)
	return saved, nil
}

// saveApp sets each of Administration's values as the screen does, a plugin's switch
// after its settings so they are checked first, and answers the settings changed.
func (s services) saveApp(ctx context.Context, a store.Account, values map[string]json.RawMessage) ([]plugin.AppSetting, error) {
	if s.admin().SetSetting == nil {
		return nil, plugin.ToolError{Message: "Studio's settings can't change here"}
	}
	listed, err := s.admin().Settings(ctx, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	keys := slices.Sorted(maps.Keys(values))
	switches := func(key string) int {
		if strings.HasSuffix(key, ".enabled") {
			return 1
		}
		return 0
	}
	slices.SortStableFunc(keys, func(x, y string) int { return switches(x) - switches(y) })
	for _, key := range keys {
		if len(s.shownSettings(listed, []string{key})) == 0 {
			return nil, plugin.ToolError{Message: "No setting " + key + "; read settings for their keys"}
		}
		if listed, err = s.admin().SetSetting(ctx, a, plugin.SettingChange{Key: key, Value: values[key]}); err != nil {
			return nil, err
		}
	}
	return s.shownSettings(listed, keys), nil
}

// benchmarks reads, queues or stops benchmark runs, as Administration › Benchmarks does.
func (s services) benchmarks(ctx context.Context, a store.Account, action, suite, model string, quick bool) (any, error) {
	admin := s.admin()
	if admin.Benchmarks == nil {
		return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
	}
	switch action {
	case "run_benchmark":
		if admin.RunBenchmark == nil {
			return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
		}
		if suite == "" {
			return nil, invalid("choose a suite, or all")
		}
		return admin.RunBenchmark(ctx, a, benchmark.Request{Suite: store.Suite(allSuites(suite)), Model: model, Quick: quick})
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

func (s services) deleteBenchmark(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID int64 `json:"id"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if s.admin().DeleteBenchmark == nil {
		return nil, plugin.ToolError{Message: "Studio can't run benchmarks here"}
	}
	return s.admin().DeleteBenchmark(ctx, a, plugin.BenchmarkID{ID: args.ID})
}
