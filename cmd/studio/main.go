package main

import (
	"context"
	"errors"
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

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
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

func run() error {
	if len(os.Args) > 1 && os.Args[1] == "import-legacy" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		return importLegacy(ctx, os.Args[2:], os.Stdout, os.Stderr)
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		return healthcheck(cfg.Listen)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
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
		apns = &push.APNS{Environment: c.Environment, Key: c.Key, KeyID: c.KeyID, TeamID: c.TeamID, Topic: c.Topic}
	}
	pushService, err := push.New(cfg.DataDir, cfg.PublicURL, apns, db, hub)
	if err != nil {
		return err
	}
	files, err := media.New(filepath.Join(cfg.DataDir, "studio"), db, hub)
	if err != nil {
		return err
	}
	authCtx, done := context.WithTimeout(ctx, 15*time.Second)
	defer done()
	accounts, err := auth.New(authCtx, db, cfg.Auth, cfg.PublicURL)
	if err != nil {
		return err
	}
	client := radiance.New(cfg.Radiance.URL, cfg.Radiance.APIKey)
	providers := queue.RadianceProviders(client, time.Second)
	jobCtx, stopJobs := context.WithCancel(context.Background())
	jobs := queue.New(jobCtx, db, files, hub, providers)
	defer func() {
		stopJobs()
		jobs.Wait()
	}()
	enabled, err := plugin.Load(ctx, plugins, cfg.Plugins, plugin.Services{Store: db, Radiance: client, Queue: jobs, Media: files, PublicURL: cfg.PublicURL}, hub)
	if err != nil {
		return err
	}
	plugin.AddProviders(providers, enabled)
	if part, ok := enabled["library"]; ok {
		jobs.SetDefaults(part.Defaults)
	}
	if err := jobs.Resume(); err != nil {
		return err
	}
	server := newServer(ctx, cfg.Listen, httpapi.API{
		Auth: accounts, DB: db, Events: hub, Media: files,
		Queue: jobs, Radiance: client, PublicURL: cfg.PublicURL, Plugins: enabled, Push: pushService,
	})
	var tasks sync.WaitGroup
	tasks.Go(func() { files.Reap(ctx) })
	tasks.Go(func() { pushService.Run(ctx) })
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
	listener, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		return err
	}
	errs := make(chan error, 1)
	go func() { errs <- server.Serve(listener) }()
	slog.Info("Studio listening", "address", cfg.Listen)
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
