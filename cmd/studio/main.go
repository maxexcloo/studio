// Command studio is the server: it reads studio.yaml, opens the database, starts the plugins and background work,
// and serves the web app. Its other uses check the settings or a running server, create an administrator and
// update the binary.
package main

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	// The scratch image has no zoneinfo; the gallery timeline reads the reader's time zone.
	_ "time/tzdata"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/updater"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// version is set at build time, as "YYYY.M.D.RUN (short SHA)", with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if err := run(); err != nil {
		slog.Error("Studio", "error", err)
		os.Exit(1)
	}
}

const usage = "usage: studio [--config <studio.yaml>] [--check | healthcheck | create-admin <username> | update [--check] [--force] | version]"

func run() error {
	flags := flag.NewFlagSet("studio", flag.ContinueOnError)
	path := flags.String("config", "", "Studio YAML configuration")
	check := flags.Bool("check", false, "parse and validate the configuration, then exit without serving")
	if err := flags.Parse(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	exePath, _ := updater.ExecutablePath()
	updater.CleanupOld(exePath)
	args := flags.Args()
	if !*check && len(args) == 1 && args[0] == "version" {
		fmt.Println(version)
		return nil
	}
	if !*check && len(args) >= 1 && args[0] == "update" {
		return updater.Command(ctx, "studio", "Studio", version, exePath, args[1:])
	}
	for {
		file, err := config.Read(*path)
		if err != nil {
			return err
		}
		settings := &appsettings.Settings{File: file, List: config.Settings(plugin.SettingTypes(plugins.All))}
		cfg, err := file.Resolve(settings.List, nil)
		if err != nil {
			return err
		}
		switch {
		case *check && len(args) == 0:
			if err := checkStored(ctx, settings, cfg.DataDir); err != nil {
				return err
			}
			fmt.Println("Studio configuration is valid")
			return nil
		case !*check && len(args) == 1 && args[0] == "healthcheck":
			if file.Path() == "" {
				if resolved, err := resolveStored(ctx, settings, cfg.DataDir); err == nil {
					cfg = resolved
				}
			}
			return healthcheck(cfg.Server.Address())
		case !*check && len(args) == 2 && args[0] == "create-admin":
			return createAdmin(ctx, settings, cfg.DataDir, args[1], os.Stdin)
		case *check || len(args) != 0:
			return errors.New(usage)
		}
		runCtx, restart := context.WithCancelCause(ctx)
		settings.Restart = func() { restart(errRestart) }
		err = serveWith(runCtx, cfg, store.Open, settings, nil, exePath, func() { restart(errUpdateRestart) })
		cause := context.Cause(runCtx)
		restart(nil)
		if err != nil || (!errors.Is(cause, errRestart) && !errors.Is(cause, errUpdateRestart)) {
			return err
		}
		slog.Info("Studio restarting")
		if runtime.GOOS == "windows" {
			if errors.Is(cause, errUpdateRestart) && exePath != "" {
				cmd := exec.Command(exePath, os.Args[1:]...)
				cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
				return cmd.Start()
			}
			continue
		}
		exe := exePath
		if exe == "" {
			exe, err = os.Executable()
			if err != nil {
				return err
			}
		}
		return syscall.Exec(exe, os.Args, os.Environ())
	}
}

var (
	errRestart       = errors.New("restart")
	errUpdateRestart = errors.New("update restart")
)

// serve runs Studio. Given settings, the app settings stored in its database fill what the file
// leaves out of cfg. A test hands over the listener it holds, as a port let go is anyone's to take.
func serve(ctx context.Context, cfg config.Config, open func(context.Context, string) (*store.Store, error), settings *appsettings.Settings, listener net.Listener) error {
	return serveWith(ctx, cfg, open, settings, listener, "", nil)
}

// serveWith listens at cfg's address unless given a listener.
func serveWith(ctx context.Context, cfg config.Config, open func(context.Context, string) (*store.Store, error), settings *appsettings.Settings, listener net.Listener, exePath string, onUpdateRestart func()) (err error) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return err
	}
	db, err := open(ctx, filepath.Join(cfg.DataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	if settings != nil {
		stored, err := db.Settings.All(ctx)
		if err != nil {
			return err
		}
		if err := db.Settings.KeepSettings(ctx, settings.File.Kept(settings.List, stored)); err != nil {
			return err
		}
		if cfg, err = settings.File.Resolve(settings.List, stored); err != nil {
			if cfgEdit, editErr := settings.File.ResolveEdit(settings.List, stored, "agent."); editErr == nil &&
				cfgEdit.Agent != nil && cfgEdit.Agent.URL == "" && (cfgEdit.Agent.ModelDir == "" || cfgEdit.Agent.LoRADir == "") {
				slog.Warn("Studio Agent needs both agent.model-dir and agent.lora-dir; starting without it")
				cfg = cfgEdit
			} else {
				return err
			}
		}
		settings.Running = settings.File.Values(settings.List, stored)
		if err := carrySaved(ctx, db, settings, stored); err != nil {
			return err
		}
	}
	db.Models.SetRoles(models.Roles(cfg.Models))
	words, err := safety.Read(cfg.Safety.WordsFile)
	if err != nil {
		return err
	}
	safety.Use(words)
	hub := events.New()
	_, ffmpeg := exec.LookPath("ffmpeg")
	_, ffprobe := exec.LookPath("ffprobe")
	if err := cmp.Or(ffmpeg, ffprobe); err != nil {
		slog.Warn("Studio makes thumbnails and edits video with ffmpeg and ffprobe; install ffmpeg", "error", err)
	}
	files, err := media.New(filepath.Join(cfg.DataDir, "studio"), db, hub)
	if err != nil {
		return err
	}
	defer files.Close()
	authCtx, done := context.WithTimeout(ctx, 15*time.Second)
	defer done()
	signIn, err := auth.New(authCtx, db, cfg.Auth, cfg.Server.PublicURL)
	if err != nil {
		return err
	}
	client := radiance.New(cfg.Radiance.URL, cfg.Radiance.APIKey).WithTextServer(cfg.Radiance.TextURL, cfg.Radiance.TextAPIKey)
	client.Fits, client.Samples = db.Models, asking.Recording(db.Statistics)
	client.SetMaskModel(cfg.Models.Mask)
	poll := time.Second
	if raw := os.Getenv("STUDIO_POLL_INTERVAL"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			poll = d
		}
	}
	providers := provider.Radiance(db, files, client, poll)
	providers["upscale"] = provider.NewUpscale(db, files, client, poll)
	jobCtx, stopJobs := context.WithCancel(context.Background())
	jobs := queue.New(jobCtx, db, files, hub, providers)
	jobs.AutoRetry(time.Duration(cfg.Generation.RetryDelay)*time.Second, cfg.Generation.RetryAttempts)
	jobs.LimitRuns(queue.RunLimits{Upscale: cfg.Generation.UpscaleRuns, Audio: cfg.Generation.AudioRuns, Cloud: cfg.Generation.CloudRuns})
	jobs.SetBreaker(queue.Breaker{After: cfg.Generation.PauseAfter, For: time.Duration(cfg.Generation.PauseMinutes) * time.Minute})
	jobs.SetGPUUse(cfg.Radiance.GPUUse)
	client.Turn = asking.Turns(jobs)
	tasks := &taskGroup{running: map[string]int{}}
	var server *http.Server
	// One deadline covers the whole stop. Work without a Radiance ID may finish first, as a restart
	// would send it again; the rest is cancelled, since a job Radiance holds resumes from its ID.
	defer func() {
		stop()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if server != nil {
			err = errors.Join(err, server.Shutdown(shutdown))
		}
		jobs.Drain(shutdown)
		if running := jobs.Running(); len(running) > 0 {
			slog.Info("Studio cancelling jobs", "jobs", running)
		}
		stopJobs()
		finished := make(chan struct{})
		go func() {
			tasks.wg.Wait()
			jobs.Wait()
			close(finished)
		}()
		select {
		case <-finished:
		case <-shutdown.Done():
			slog.Warn("Studio stopping with work still running", "tasks", tasks.names(), "jobs", jobs.Running())
		}
		err = errors.Join(err, jobs.Requeue(context.Background()))
	}()
	pace := cfg.Background
	background := upkeep.New(client.FleetLoad, upkeep.Window{From: pace.From, To: pace.To, Location: pace.Location}, pace.MaxPerMinute)
	for task, hours := range map[upkeep.Task]string{upkeep.Captions: pace.CaptionsWindow, upkeep.DreamReviews: pace.DreamReviewsWindow, upkeep.Embeddings: pace.EmbeddingsWindow} {
		if hours == "" {
			continue
		}
		from, to, err := config.Hours("background."+string(task)+"-window", hours)
		if err != nil {
			return err
		}
		background.SetHours(task, upkeep.Window{From: from, To: to, Location: pace.Location})
	}
	background.Between = jobs.BetweenDream
	background.SetIdle(time.Duration(pace.IdleMinutes) * time.Minute)
	jobs.SetOnAttend(background.Touch)
	for _, event := range []string{"job.done", "job.failed", "job.cancelled"} {
		hub.Observe(event, func(int64, any) { background.Wake() })
	}
	services := plugin.Services{Ideas: ideas.NewMemory(), Store: db, Radiance: client, Background: background, Queue: jobs, Media: files, PublicURL: cfg.Server.PublicURL, DataDir: cfg.DataDir, Version: version,
		SingleUser: signIn.SingleUser(),
		Models:     cfg.Models, Switches: pace, Assistant: &choosing.Assistant{Model: cfg.Models.Text, Away: cfg.Models.BackgroundText, Vision: cfg.Models.Vision,
			Presets: db.Settings.Preset, LocalChat: choosing.LocalChat(client, db.Models), Unattended: jobs.Unattended,
			Restricted: func(ctx context.Context, model string) bool {
				restricted, err := db.Models.RestrictedModel(ctx, model)
				return err != nil || restricted
			},
			LocalModels: func(ctx context.Context, a accounts.Account) ([]radiance.Model, error) {
				return client.Catalogue(ctx, db.Models, a)
			}}, Admin: &plugin.Admin{}}
	if a := cfg.Agent; a != nil && a.URL != "" {
		services.Agent = agent.NewClient(a.URL, a.APIKey)
	} else if a != nil && a.ModelDir != "" && a.LoRADir != "" {
		services.Agent, err = agent.Start(ctx, agent.Config{MaxBytes: agent.MaxBytes, Fleet: a.RadianceConfig,
			Directories: map[string][]string{"loras": {a.LoRADir}, "models": append([]string{a.ModelDir}, a.ExtraModelDirs...)},
			Sources:     agent.Sources(a.CivitaiToken, a.HFToken)})
		if err != nil {
			return fmt.Errorf("agent: %w", err)
		}
	}
	described := gallery.New(db, files, client, background, hub, cfg.Models, pace, services.Assistant)
	services.Gallery = described
	textURL, textKey := cfg.Radiance.URL, cfg.Radiance.APIKey
	if cfg.Radiance.TextURL != "" {
		textURL, textKey = cfg.Radiance.TextURL, cfg.Radiance.TextAPIKey
	}
	benchmarks := benchmark.NewRunner(ctx, db, client, textURL, textKey,
		map[statistics.Suite]string{statistics.SuiteBetterBench: cfg.Benchmarks.BetterBench, statistics.SuiteQualityBench: cfg.Benchmarks.QualityBench})
	benchmarks.Vision = func() string { return services.StudioModels().Vision }
	api := httpapi.API{
		Auth: signIn, DB: db, Events: hub, Media: files, Gallery: described, Background: background,
		Queue: jobs, Radiance: client, Assistant: services.Assistant, PublicURL: cfg.Server.PublicURL, Version: version,
		Settings: settings, Agent: services.Agent, Benchmarks: benchmarks,
	}
	idleFor := time.Duration(pace.IdleMinutes) * time.Minute
	if idleFor <= 0 {
		idleFor = 5 * time.Minute
	}
	var upd *updater.Updater
	if exePath != "" {
		upd = updater.Detect(updater.Options{
			ExecutablePath: exePath,
			Version:        version,
			Mode:           cfg.Updates.Mode,
			IsIdle: func() bool {
				return len(jobs.Running()) == 0 && background.IdleFor(idleFor) && !services.Agent.Stops(ctx)
			},
			OnChange:  func(s updater.Status) { api.PublishUpdate(ctx, s) },
			OnRestart: onUpdateRestart,
		})
		api.Updater = upd
	}
	*services.Admin = api.Admin()
	waiting := plugin.Waiting(withCore(cfg), cfg.Plugins, services)
	for _, id := range slices.Sorted(maps.Keys(waiting)) {
		slog.Warn("Studio starting without a plugin", "plugin", id, "reason", waiting[id])
	}
	cfg = without(cfg, waiting)
	useModels := func(m config.Models) {
		db.Models.SetRoles(models.Roles(m))
		services.Assistant.SetModels(m.Text, m.BackgroundText, m.Vision)
		client.SetMaskModel(m.Mask)
	}
	useModels(cfg.Models)
	enabled, err := plugin.Load(ctx, withCore(cfg), cfg.Plugins, services, hub, httpapi.Tools)
	if err != nil {
		return err
	}
	if err := takeModels(ctx, db, settings); err != nil {
		return err
	}
	plugin.AddProviders(providers, enabled)
	if dream := enabled["dream"].Dream; dream != nil && described != nil && services.Switches.DreamReviews {
		described.Unreviewed = dream.Unreviewed
	}
	gateway := enabled["cloud"].Cloud
	if err := assistantCloud(cfg, gateway); err != nil {
		return err
	}
	if gateway != nil {
		services.Assistant.CloudChat, services.Assistant.CloudModels = gateway.Chat, gateway.Models
		client.Gateway = gateway.Gateway
	}
	if settings != nil {
		settings.Waiting = waiting
		settings.Check = func(c config.Config, key string) error {
			// A waiting plugin's own settings are checked as if it ran, as it will once its key is there.
			others := maps.Clone(waiting)
			maps.DeleteFunc(others, func(id, _ string) bool { return strings.HasPrefix(key, "plugins."+id+".") })
			err := checkPlugins(without(c, others), services)
			if _, unset := errors.AsType[*plugin.EnvError](err); unset && len(others) < len(waiting) && !strings.HasSuffix(key, ".enabled") {
				return nil
			}
			return err
		}
		settings.Apply = func(c config.Config) {
			c = without(c, waiting)
			jobs.SetGPUUse(c.Radiance.GPUUse)
			// Embedding takes a restart, as everything is embedded again.
			c.Models.Embedding = cfg.Models.Embedding
			useModels(c.Models)
			publishWork(ctx, db, hub)
			if upd != nil {
				upd.SetMode(c.Updates.Mode)
			}
		}
	}
	jobs.SetPrepare(enabled["library"].Prepare, enabled["assistant"].Prepare)
	jobs.SetExpand(enabled["assistant"].Expand, enabled["library"].Expand)
	if err := jobs.Resume(); err != nil {
		return err
	}
	api.Plugins = enabled
	*services.Admin = api.Admin()
	server = newServer(ctx, cfg.Server.Address(), api)
	if described != nil {
		tasks.Go("describe", func() { described.Run(ctx) })
	}
	benchmarks.Resume()
	tasks.Go("benchmark", func() { <-ctx.Done(); benchmarks.Wait() })
	// Until the jobs a stop lets finish have, so their samples are kept too.
	tasks.Go("keep performance samples", func() { db.Statistics.KeepSamples(jobCtx) })
	tasks.Go("refresh database statistics", func() { db.KeepOptimised(ctx) })
	tasks.Go("reap", func() { files.Reap(ctx) })
	tasks.Go("erase deleted accounts", func() { api.EraseDeleted(ctx) })
	if days := cfg.Gallery.ArchiveUnratedDays; days > 0 {
		tasks.Go("archive unrated", func() { files.ArchiveUnrated(ctx, days) })
	}
	tasks.Go("measure", func() { files.Measure(ctx) })
	tasks.Go("measure dimensions", func() { files.MeasureDimensions(ctx) })
	tasks.Go("make displays", func() { files.MakeDisplays(ctx) })
	if upd != nil {
		tasks.Go("updates", func() { upd.Run(ctx) })
	}
	for name, part := range enabled {
		for _, task := range part.Tasks {
			tasks.Go(name, func() { task(ctx) })
		}
	}
	if listener == nil {
		if listener, err = net.Listen("tcp", cfg.Server.Address()); err != nil {
			return err
		}
	}
	errs := make(chan error, 1)
	go func() { errs <- server.Serve(listener) }()
	slog.Info("Studio listening", "address", cfg.Server.Address())
	select {
	case err := <-errs:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
	}
	return nil
}

// taskGroup runs Studio's background work by name, so a stop that runs out of time can say what is left.
type taskGroup struct {
	wg      sync.WaitGroup
	mu      sync.Mutex
	running map[string]int
}

func (t *taskGroup) Go(name string, task func()) {
	t.mu.Lock()
	t.running[name]++
	t.mu.Unlock()
	t.wg.Go(func() {
		defer func() {
			t.mu.Lock()
			if t.running[name]--; t.running[name] == 0 {
				delete(t.running, name)
			}
			t.mu.Unlock()
		}()
		task()
	})
}

func (t *taskGroup) names() []string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return slices.Sorted(maps.Keys(t.running))
}

// resolveStored resolves the file together with any settings already stored in SQLite, without
// migrating it, as Studio may be running.
func resolveStored(ctx context.Context, app *appsettings.Settings, dataDir string) (config.Config, error) {
	stored, err := settings.StoredSettings(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return config.Config{}, err
	}
	return app.File.Resolve(app.List, stored)
}

// checkStored checks the file with the settings stored in its database, if there is one yet, as
// Studio would start with them.
func checkStored(ctx context.Context, settings *appsettings.Settings, dataDir string) error {
	cfg, err := resolveStored(ctx, settings, dataDir)
	if err != nil {
		return err
	}
	return checkPlugins(cfg, plugin.Services{PublicURL: cfg.Server.PublicURL})
}

// carrySaved names the settings that left the app but still run on a value it saved, and forgets such a
// value once studio.yaml or the environment sets its key, so taking that out again means the default.
func carrySaved(ctx context.Context, db *store.Store, settings *appsettings.Settings, stored map[string]json.RawMessage) error {
	applying, done := settings.File.Saved(settings.List, stored)
	for _, key := range applying {
		slog.Warn("Studio runs on a value saved in the app for a setting only studio.yaml sets now; add it there", "setting", key, "value", string(stored[key]), "variable", config.EnvVar(key))
	}
	if len(done) == 0 {
		return nil
	}
	return db.Settings.ForgetSettings(ctx, done)
}

// takeModels moves the model settings from before the roles onto Library's records, and names those
// studio.yaml or the environment still holds.
func takeModels(ctx context.Context, db *store.Store, settings *appsettings.Settings) error {
	var dreams []string
	var listed bool
	if settings != nil {
		dreams, listed = settings.File.OldDreamModels()
		for _, key := range settings.File.Retired() {
			if key == config.MicroBenchmark {
				slog.Warn("Studio no longer runs this benchmark, so its setting does nothing; take it out", "setting", key, "variable", config.EnvVar(key))
				continue
			}
			slog.Warn("Studio read a setting Administration › Models or Library replaced; take it out", "setting", key)
		}
	}
	return modelrecords.Take(ctx, db, config.DreamModels, dreams, listed)
}

// publishWork tells everyone new work starts on other models.
func publishWork(ctx context.Context, db *store.Store, hub *events.Hub) {
	work, version, err := db.Settings.Work(ctx)
	if err == nil {
		err = db.Settings.PublishWork(ctx, hub.Publish, settings.SavedWork{Work: work, Version: version})
	}
	if err != nil {
		slog.Error("Studio could not say its models changed", "error", err)
	}
}

// checkPlugins configures cfg's enabled plugins as Studio's start does and checks the assistant.
func checkPlugins(cfg config.Config, services plugin.Services) error {
	services.PublicURL, services.Models = cfg.Server.PublicURL, cfg.Models
	parts, err := plugin.Check(withCore(cfg), cfg.Plugins, services)
	if err != nil {
		return err
	}
	return assistantCloud(cfg, parts["cloud"].Cloud)
}

// without is cfg with the waiting plugins off and, while Cloud waits, no cloud assistant or embedding
// model.
func without(cfg config.Config, waiting map[string]string) config.Config {
	cfg.Plugins = maps.Clone(cfg.Plugins)
	for id := range waiting {
		cfg.Plugins[id] = config.Plugin{}
	}
	if waiting["cloud"] != "" {
		for _, model := range []*string{&cfg.Models.Text, &cfg.Models.BackgroundText, &cfg.Models.Embedding} {
			if modelnames.IsCloud(*model) {
				*model = ""
			}
		}
	}
	return cfg
}

// withCore is the compiled-in plugins with the assistant and Library, parts of every Studio.
func withCore(cfg config.Config) map[string]plugin.Plugin {
	registered := maps.Clone(plugins.All)
	registered["assistant"] = assistant.Plugin{}
	registered["library"] = library.Plugin{AdapterPaths: cfg.Library.AdapterPaths}
	return registered
}

// assistantCloud checks a cloud assistant or embedding model has the Cloud plugin's chat gateway.
func assistantCloud(cfg config.Config, gateway *plugin.Cloud) error {
	if (modelnames.IsCloud(cfg.Models.Text) || modelnames.IsCloud(cfg.Models.BackgroundText)) && gateway == nil {
		return errors.New("models.text and models.background-text: a cloud model needs plugins.cloud.chat")
	}
	if modelnames.IsCloud(cfg.Models.Embedding) && (gateway == nil || gateway.Gateway == nil) {
		return errors.New("models.embedding: a cloud model needs plugins.cloud.chat")
	}
	return nil
}

// createAdmin makes local sign-in's first administrator in Studio's database, without serving. The
// password comes from STUDIO_ADMIN_PASSWORD or, failing that, the first line of input.
func createAdmin(ctx context.Context, settings *appsettings.Settings, dataDir, username string, input io.Reader) error {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	db, err := store.Open(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	stored, err := db.Settings.All(ctx)
	if err != nil {
		return err
	}
	cfg, err := settings.File.Resolve(settings.List, stored)
	if err != nil {
		return err
	}
	if cfg.Auth.Mode != "local" && !(cfg.Auth.Mode == "oidc" && cfg.Auth.PasswordSignIn) {
		return errors.New("create-admin: auth.mode must be local, or oidc with auth.password-sign-in")
	}
	password := os.Getenv("STUDIO_ADMIN_PASSWORD")
	if password == "" {
		line, err := bufio.NewReader(input).ReadString('\n')
		if err != nil && err != io.EOF {
			return err
		}
		password = strings.TrimRight(line, "\r\n")
	}
	account, err := auth.CreateAdmin(ctx, db, username, password)
	if err != nil {
		return err
	}
	fmt.Println("Created administrator", account.Name)
	return nil
}

func newServer(ctx context.Context, listen string, api httpapi.API) *http.Server {
	// A proxy may hold one HTTP/2 connection for everything, so an event stream doesn't take one of
	// the few a browser opens to a host over HTTP/1.
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	server := &http.Server{
		Addr:              listen,
		Protocols:         &protocols,
		Handler:           api.Handler(),
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       time.Minute,
	}
	server.RegisterOnShutdown(api.Events.Close)
	return server
}

func healthcheck(listen string) error {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return err
	}
	switch host {
	case "", "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{}}
	res, err := client.Get("http://" + net.JoinHostPort(host, port) + "/api/ping")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("Studio ping returned HTTP %d", res.StatusCode)
	}
	return nil
}
