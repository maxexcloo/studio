package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"
	// The scratch image has no zoneinfo; the gallery timeline reads the reader's time zone.
	_ "time/tzdata"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/downloader"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/legacy"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/push"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// version is set at build time, as "YYYY.M.D.RUN (short SHA)", with -ldflags "-X main.version=...".
var version = "dev"

var plugins = map[string]plugin.Plugin{
	"chat": chat.Plugin{}, "civitai": civitai.Plugin{}, "cloud": cloud.Plugin{},
	"compare": compare.Plugin{}, "dream": dream.Plugin{}, "library": library.Plugin{}, "mcp": mcp.Plugin{}, "reddit": reddit.Plugin{}, "taste": taste.Plugin{},
}

func main() {
	if err := run(); err != nil {
		slog.Error("Studio", "error", err)
		os.Exit(1)
	}
}

const usage = "usage: studio --config <studio.yaml> [--check | healthcheck | import-legacy <options> | verify-legacy-copy <options>]"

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
	if len(args) > 0 && args[0] == "import-legacy" && !*check {
		return importLegacy(ctx, *path, args[1:], os.Stdout, os.Stderr)
	}
	if len(args) > 0 && args[0] == "verify-legacy-copy" && !*check {
		return verifyLegacyCopy(ctx, *path, args[1:], os.Stdout, os.Stderr)
	}
	cfg, err := config.Load(*path)
	if err != nil {
		return err
	}
	switch {
	case *check && len(args) == 0:
		fmt.Println("Studio configuration is valid")
		return nil
	case !*check && len(args) == 1 && args[0] == "healthcheck":
		return healthcheck(cfg.Server.Address())
	case *check || len(args) != 0:
		return errors.New(usage)
	}
	return serve(ctx, cfg, store.Open)
}

func serve(ctx context.Context, cfg config.Config, open func(context.Context, string) (*store.Store, error)) error {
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
	hub := events.New()
	var apns *push.APNS
	if c := cfg.Push.APNS; c != nil {
		apns = &push.APNS{Key: c.Key, KeyID: c.KeyID, TeamID: c.TeamID, Topic: c.Topic}
	}
	pushService, err := push.New(cfg.DataDir, cfg.Server.PublicURL, apns, db, hub)
	if err != nil {
		return err
	}
	files, err := media.New(filepath.Join(cfg.DataDir, "studio"), db, hub)
	if err != nil {
		return err
	}
	var syncer *legacy.Syncer
	if cfg.Legacy != nil {
		files.UseLegacy(cfg.Legacy.Source)
		syncer = legacy.NewSyncer(cfg.Legacy.Source, cfg.DataDir, cfg.Legacy.Interval, db, files, hub)
		files.YieldDisplays(func() bool { return syncer.Status().Running })
	}
	authCtx, done := context.WithTimeout(ctx, 15*time.Second)
	defer done()
	accounts, err := auth.New(authCtx, db, cfg.Auth, cfg.Server.PublicURL)
	if err != nil {
		return err
	}
	client := radiance.New(cfg.Radiance.URL, cfg.Radiance.APIKey)
	learnFleet := func() {
		if err := client.LearnFleet(ctx, db); err != nil && ctx.Err() == nil {
			slog.Warn("Studio could not read model capabilities from Radiance's fleet", "error", err)
		}
	}
	client.OnReconnect(learnFleet)
	go learnFleet()
	providers := queue.RadianceProviders(client, time.Second)
	providers["upscale"] = queue.NewUpscale(db, files, client, 2*time.Second)
	jobCtx, stopJobs := context.WithCancel(context.Background())
	jobs := queue.New(jobCtx, db, files, hub, providers)
	defer func() {
		stopJobs()
		jobs.Wait()
	}()
	pace := cfg.Background
	background := radiance.NewBackground(client.FleetLoad, radiance.Window{From: pace.From, To: pace.To, Location: pace.Location}, pace.MaxPerMinute)
	services := plugin.Services{Store: db, Radiance: client, Background: background, Queue: jobs, Media: files, PublicURL: cfg.Server.PublicURL,
		Assistant: &radiance.Assistant{Model: cfg.AssistantModel, Fallback: cfg.AssistantFallbackModel, Vision: cfg.AssistantVisionModel}}
	if d := cfg.Downloader; d != nil {
		services.Downloader = downloader.NewClient(d.URL, d.Key)
	}
	enabled, err := plugin.Load(ctx, plugins, cfg.Plugins, services, hub)
	if err != nil {
		return err
	}
	plugin.AddProviders(providers, enabled)
	if radiance.CloudModel(cfg.AssistantModel) || radiance.CloudModel(cfg.AssistantVisionModel) {
		cloud := enabled["cloud"].Cloud
		if cloud == nil {
			return errors.New("assistant-model and assistant-vision-model: a cloud model needs plugins.cloud.chat")
		}
		services.Assistant.CloudChat = cloud.Chat
	}
	if part, ok := enabled["library"]; ok {
		jobs.SetPrepare(part.Prepare)
		jobs.SetExpand(part.Expand)
	}
	if err := jobs.Resume(); err != nil {
		return err
	}
	var shareKey []byte
	if cfg.Shares != nil {
		shareKey = []byte(cfg.Shares.SigningKey)
	}
	described := gallery.New(db, files, client, background, hub, cfg.Gallery.VisionModel, cfg.Gallery.EmbeddingModel, services.Assistant)
	server := newServer(ctx, cfg.Server.Address(), httpapi.API{
		Auth: accounts, DB: db, Events: hub, Media: files, Gallery: described,
		Queue: jobs, Radiance: client, PublicURL: cfg.Server.PublicURL, Plugins: enabled, Push: pushService, Legacy: syncer, Version: version,
		ShareKey: shareKey,
	})
	var tasks sync.WaitGroup
	if described != nil {
		tasks.Go(func() { described.Run(ctx) })
	}
	tasks.Go(func() { files.Reap(ctx) })
	tasks.Go(func() { files.Measure(ctx) })
	tasks.Go(func() { files.MakeDisplays(ctx) })
	tasks.Go(func() { pushService.Run(ctx) })
	if syncer != nil {
		tasks.Go(func() { syncer.Run(ctx) })
	}
	if cfg.Plugins["taste"].Enabled {
		tasks.Go(func() { watchImports(ctx, cfg.DataDir, hub) })
	}
	for _, part := range enabled {
		for _, task := range part.Tasks {
			tasks.Go(func() { task(ctx) })
		}
	}
	defer func() {
		stop()
		tasks.Wait()
	}()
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
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		err := server.Shutdown(shutdown)
		jobs.Drain(shutdown)
		return err
	}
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
