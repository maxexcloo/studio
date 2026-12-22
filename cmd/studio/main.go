package main

import (
	"bufio"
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
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// version is set at build time, as "YYYY.M.D.RUN (short SHA)", with -ldflags "-X main.version=...".
var version = "dev"

var plugins = map[string]plugin.Plugin{
	"chat": chat.Plugin{}, "civitai": civitai.Plugin{}, "cloud": cloud.Plugin{},
	"compare": compare.Plugin{}, "dream": dream.Plugin{}, "mcp": mcp.Plugin{}, "push": push.Plugin{}, "reddit": reddit.Plugin{}, "shares": shares.Plugin{}, "taste": taste.Plugin{},
}

func main() {
	if err := run(); err != nil {
		slog.Error("Studio", "error", err)
		os.Exit(1)
	}
}

const usage = "usage: studio [--config <studio.yaml>] [--check | healthcheck | create-admin <username>]"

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
	args := flags.Args()
	for {
		file, err := config.Read(*path)
		if err != nil {
			return err
		}
		settings := &httpapi.Settings{File: file, List: config.Settings(plugin.SettingTypes(plugins))}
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
			return healthcheck(cfg.Server.Address())
		case !*check && len(args) == 2 && args[0] == "create-admin":
			return createAdmin(ctx, settings, cfg.DataDir, args[1], os.Stdin)
		case *check || len(args) != 0:
			return errors.New(usage)
		}
		runCtx, restart := context.WithCancelCause(ctx)
		settings.Restart = func() { restart(errRestart) }
		err = serve(runCtx, cfg, store.Open, settings)
		restart(nil)
		if err != nil || !errors.Is(context.Cause(runCtx), errRestart) {
			return err
		}
		slog.Info("Studio restarting")
		if runtime.GOOS == "windows" {
			continue
		}
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		return syscall.Exec(exe, os.Args, os.Environ())
	}
}

var errRestart = errors.New("restart")

// serve runs Studio. Given settings, the app settings stored in its database fill what the file
// leaves out of cfg.
func serve(ctx context.Context, cfg config.Config, open func(context.Context, string) (*store.Store, error), settings *httpapi.Settings) (err error) {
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
		stored, err := db.Settings(ctx)
		if err != nil {
			return err
		}
		if err := db.KeepSettings(ctx, settings.File.Kept(settings.List, stored)); err != nil {
			return err
		}
		if cfg, err = settings.File.Resolve(settings.List, stored); err != nil {
			return err
		}
		settings.Running = settings.File.Values(settings.List, stored)
	}
	hub := events.New()
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		slog.Warn("Studio makes thumbnails and edits video with ffmpeg and ffprobe; install ffmpeg", "error", err)
	} else if _, err := exec.LookPath("ffprobe"); err != nil {
		slog.Warn("Studio makes thumbnails and edits video with ffmpeg and ffprobe; install ffmpeg", "error", err)
	}
	files, err := media.New(filepath.Join(cfg.DataDir, "studio"), db, hub)
	if err != nil {
		return err
	}
	authCtx, done := context.WithTimeout(ctx, 15*time.Second)
	defer done()
	accounts, err := auth.New(authCtx, db, cfg.Auth, cfg.Server.PublicURL)
	if err != nil {
		return err
	}
	client := radiance.New(cfg.Radiance.URL, cfg.Radiance.APIKey)
	client.Fits, client.Samples = db, db
	providers := queue.RadianceProviders(client, time.Second)
	providers["upscale"] = queue.NewUpscale(db, files, client, time.Second)
	jobCtx, stopJobs := context.WithCancel(context.Background())
	jobs := queue.New(jobCtx, db, files, hub, providers)
	jobs.AutoRetry(time.Duration(cfg.Generation.RetryDelay)*time.Second, cfg.Generation.RetryAttempts)
	jobs.LimitRuns(queue.RunLimits{Upscale: cfg.Generation.UpscaleRuns, Audio: cfg.Generation.AudioRuns, Cloud: cfg.Generation.CloudRuns})
	jobs.SetBreaker(queue.Breaker{After: cfg.Generation.PauseAfter, For: time.Duration(cfg.Generation.PauseMinutes) * time.Minute})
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
	}()
	pace := cfg.Background
	background := radiance.NewBackground(client.FleetLoad, radiance.Window{From: pace.From, To: pace.To, Location: pace.Location}, pace.MaxPerMinute)
	background.SetIdle(time.Duration(pace.IdleMinutes) * time.Minute)
	services := plugin.Services{Store: db, Radiance: client, Background: background, Queue: jobs, Media: files, PublicURL: cfg.Server.PublicURL, DataDir: cfg.DataDir, Version: version,
		Models: cfg.Models, Switches: pace, Assistant: &radiance.Assistant{Model: cfg.Assistant.Model, Away: cfg.Assistant.AwayModel, Fallback: cfg.Assistant.FallbackModel,
			Unattended: func(ctx context.Context) bool { away, err := db.Away(ctx); return err == nil && away }}}
	if a := cfg.Agent; a != nil && a.URL != "" {
		services.Agent = agent.NewClient(a.URL, a.APIKey)
	} else if a != nil {
		services.Agent, err = agent.Start(ctx, agent.Config{MaxBytes: agent.MaxBytes, Fleet: a.RadianceConfig,
			Directories: map[string]string{"loras": a.LoRADir, "models": a.ModelDir},
			Sources:     agent.Sources(a.CivitaiToken, a.HFToken)})
		if err != nil {
			return fmt.Errorf("agent: %w", err)
		}
	}
	described := gallery.New(db, files, client, background, hub, cfg.Models, pace, services.Assistant)
	services.Gallery = described
	registered, configs, err := withLibrary(cfg)
	if err != nil {
		return err
	}
	enabled, err := plugin.Load(ctx, registered, configs, services, hub, tools.Studio)
	if err != nil {
		return err
	}
	plugin.AddProviders(providers, enabled)
	gateway := enabled["cloud"].Cloud
	if err := assistantCloud(cfg, gateway); err != nil {
		return err
	}
	if gateway != nil {
		services.Assistant.CloudChat, services.Assistant.CloudModels = gateway.Chat, gateway.Models
	}
	if settings != nil {
		settings.Check = func(c config.Config) error { return checkPlugins(c, services) }
	}
	jobs.SetPrepare(enabled["library"].Prepare, enabled["chat"].Prepare)
	jobs.SetExpand(enabled["chat"].Expand, enabled["library"].Expand)
	if err := jobs.Resume(); err != nil {
		return err
	}
	benchmarks := benchmark.NewRunner(ctx, db, client, cfg.Radiance.URL, cfg.Radiance.APIKey,
		map[store.Suite]string{store.SuiteBetterBench: cfg.Benchmarks.BetterBench, store.SuiteQualityBench: cfg.Benchmarks.QualityBench})
	server = newServer(ctx, cfg.Server.Address(), httpapi.API{
		Auth: accounts, DB: db, Events: hub, Media: files, Gallery: described, Background: background,
		Queue: jobs, Radiance: client, Assistant: services.Assistant, PublicURL: cfg.Server.PublicURL, Plugins: enabled, Version: version,
		Settings: settings, Agent: services.Agent != nil, Benchmarks: benchmarks,
	})
	if described != nil {
		tasks.Go("describe", func() { described.Run(ctx) })
	}
	tasks.Go("benchmark", func() { <-ctx.Done(); benchmarks.Wait() })
	tasks.Go("keep performance samples", func() { db.KeepSamples(ctx) })
	tasks.Go("reap", func() { files.Reap(ctx) })
	if days := cfg.Gallery.ArchiveUnratedDays; days > 0 {
		tasks.Go("archive unrated", func() { files.ArchiveUnrated(ctx, days) })
	}
	tasks.Go("measure", func() { files.Measure(ctx) })
	tasks.Go("measure dimensions", func() { files.MeasureDimensions(ctx) })
	tasks.Go("make displays", func() { files.MakeDisplays(ctx) })
	for name, part := range enabled {
		for _, task := range part.Tasks {
			tasks.Go(name, func() { task(ctx) })
		}
	}
	listener, err := net.Listen("tcp", cfg.Server.Address())
	if err != nil {
		return err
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

// checkStored checks the file with the settings stored in its database, if there is one yet, as
// Studio would start with them.
func checkStored(ctx context.Context, settings *httpapi.Settings, dataDir string) error {
	var stored map[string]json.RawMessage
	path := filepath.Join(dataDir, "studio.sqlite")
	if _, err := os.Stat(path); err == nil {
		db, err := store.Open(ctx, path)
		if err != nil {
			return err
		}
		stored, err = db.Settings(ctx)
		db.Close()
		if err != nil {
			return err
		}
	}
	cfg, err := settings.File.Resolve(settings.List, stored)
	if err != nil {
		return err
	}
	return checkPlugins(cfg, plugin.Services{PublicURL: cfg.Server.PublicURL})
}

// checkPlugins configures cfg's enabled plugins as Studio's start does and checks the assistant.
func checkPlugins(cfg config.Config, services plugin.Services) error {
	services.PublicURL, services.Models = cfg.Server.PublicURL, cfg.Models
	registered, configs, err := withLibrary(cfg)
	if err != nil {
		return err
	}
	gateway, err := plugin.Check(registered, configs, services)
	if err == nil {
		err = assistantCloud(cfg, gateway)
	}
	return err
}

// withLibrary adds Library, which every Studio runs, to the configured plugins.
func withLibrary(cfg config.Config) (map[string]plugin.Plugin, map[string]config.Plugin, error) {
	if _, ok := cfg.Plugins["library"]; ok {
		return nil, nil, errors.New("plugins.library: Library is part of every Studio; its setting is library.adapter-paths")
	}
	registered, configs := maps.Clone(plugins), maps.Clone(cfg.Plugins)
	registered["library"] = library.Plugin{AdapterPaths: cfg.Library.AdapterPaths}
	if configs == nil {
		configs = map[string]config.Plugin{}
	}
	configs["library"] = config.Plugin{Enabled: true}
	return registered, configs, nil
}

// assistantCloud checks a cloud assistant model has the Cloud plugin's chat gateway.
func assistantCloud(cfg config.Config, gateway *plugin.Cloud) error {
	if (radiance.CloudModel(cfg.Assistant.Model) || radiance.CloudModel(cfg.Assistant.AwayModel)) && gateway == nil {
		return errors.New("assistant.model and assistant.away-model: a cloud model needs plugins.cloud.chat")
	}
	return nil
}

// createAdmin makes local sign-in's first administrator in Studio's database, without serving. The
// password comes from STUDIO_ADMIN_PASSWORD or, failing that, the first line of input.
func createAdmin(ctx context.Context, settings *httpapi.Settings, dataDir, username string, input io.Reader) error {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	db, err := store.Open(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	stored, err := db.Settings(ctx)
	if err != nil {
		return err
	}
	cfg, err := settings.File.Resolve(settings.List, stored)
	if err != nil {
		return err
	}
	if cfg.Auth.Mode != "local" {
		return errors.New("create-admin: auth.mode must be local")
	}
	password := os.Getenv("STUDIO_ADMIN_PASSWORD")
	if password == "" {
		line, err := bufio.NewReader(input).ReadString('\n')
		if err != nil && err != io.EOF {
			return err
		}
		password = strings.TrimRight(line, "\r\n")
	}
	accounts, err := auth.New(ctx, db, cfg.Auth, cfg.Server.PublicURL)
	if err != nil {
		return err
	}
	account, err := accounts.CreateAdmin(ctx, username, password)
	if err != nil {
		return err
	}
	fmt.Println("Created administrator", account.Name)
	return nil
}

func newServer(ctx context.Context, listen string, api httpapi.API) *http.Server {
	server := &http.Server{
		Addr:              listen,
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
