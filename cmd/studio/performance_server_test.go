package main

import (
	"context"
	"database/sql"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
	"github.com/maxexcloo/studio/internal/upkeep"
	"go.yaml.in/yaml/v4"
)

// loopbackServer is a free port of Studio's own, with the listener that keeps other tests' servers off
// it until Studio serves there.
func loopbackServer(t testing.TB) (config.Server, net.Listener) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	t.Cleanup(func() { listener.Close() })
	server := config.Server{Host: "127.0.0.1", Port: port}
	server.PublicURL = "http://" + server.Address()
	return server, listener
}

func ready(ctx context.Context, address string) error {
	client := &http.Client{Timeout: 200 * time.Millisecond}
	interval := time.NewTicker(2 * time.Millisecond)
	defer interval.Stop()
	defer client.CloseIdleConnections()
	for {
		req, err := http.NewRequestWithContext(ctx, "GET", "http://"+address+"/api/ping", nil)
		if err != nil {
			return err
		}
		if res, err := client.Do(req); err == nil {
			_, readErr := io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if readErr == nil && res.StatusCode == http.StatusOK {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-interval.C:
		}
	}
}

func coldStarts(t *testing.T, data perfDatabase) {
	binary := os.Getenv("STUDIO_PERF_BINARY")
	if binary == "" {
		t.Fatal("set STUDIO_PERF_BINARY to a CGO-free Studio binary")
	}
	const starts = 12
	samples := make([]time.Duration, 0, starts)
	configPath := filepath.Join(t.TempDir(), "studio.yaml")
	for range starts {
		server, listener := loopbackServer(t)
		// A Studio of its own process listens for itself.
		listener.Close()
		addr := server.Address()
		raw, err := yaml.Marshal(map[string]any{"data-dir": data.dir,
			"server":   map[string]any{"host": server.Host, "port": server.Port, "public-url": server.PublicURL},
			"auth":     map[string]string{"mode": "single-user"},
			"radiance": map[string]string{"url": "http://127.0.0.1:1", "api-key-env": "STUDIO_PERF_PROVIDER"}})
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(configPath, raw, 0o600); err != nil {
			t.Fatal(err)
		}
		command := exec.Command(binary, "--config", configPath)
		command.Env = append(os.Environ(), "STUDIO_PERF_PROVIDER=fixture")
		start := time.Now()
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		deadline, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		err = ready(deadline, addr)
		samples = append(samples, time.Since(start))
		cancel()
		_ = command.Process.Signal(os.Interrupt)
		if waitErr := command.Wait(); err == nil && waitErr != nil {
			err = waitErr
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	first := samples[0]
	t.Logf("cold process: n=%d, first=%s p50=%s max=%s, OS caches retained", starts,
		first, percentile(samples, 50), samples[len(samples)-1])
	if samples[len(samples)-1] >= time.Second {
		t.Error("/api/ping readiness missed the 1 s budget")
	}
}

func idlePerformance(t *testing.T, data perfDatabase) {
	ctx := t.Context()
	server, listener := loopbackServer(t)
	cfg := config.Config{
		Server: server, DataDir: data.dir, Auth: config.Auth{Mode: "single-user"},
		Radiance:   config.Radiance{URL: "http://127.0.0.1:1", APIKey: "fixture"},
		Background: config.Background{MaxPerMinute: 12, Captions: true, Titles: true, Embeddings: true, DreamReviews: true, DreamProposals: true},
		Models:     config.Models{Embedding: "fixture"},
		Plugins: map[string]config.Plugin{
			"taste": {Enabled: true},
			"dream": {Enabled: true, Settings: map[string]any{"models": []string{"fixture-model"}, "daily-limit-images": 20}},
		},
	}
	client := radiance.New(cfg.Radiance.URL, cfg.Radiance.APIKey)
	if _, err := plugin.Load(ctx, plugins.All, cfg.Plugins, plugin.Services{Store: data.db, Radiance: client, Background: upkeep.New(client.FleetLoad, upkeep.Window{}, 6000), Models: cfg.Models, Switches: cfg.Background}, events.New(), httpapi.Tools); err != nil {
		t.Fatal(err)
	}
	err := data.db.Write(ctx, func(tx *sql.Tx) error {
		for _, a := range data.accounts {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings)
				VALUES (?,0,'exploring','{"pauseAfterUnseenImages":3,"pauseAfterUnseenVideos":3,"mixComparisons":0}')`, a.ID); err != nil {
				return err
			}
			for range 3 {
				if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at)
					VALUES (?,'single','image','ready','fixture','fixture',0)`, a.ID); err != nil {
					return err
				}
			}
		}
		// Model a fully processed import, with durable work initially empty.
		_, err := tx.ExecContext(ctx, "UPDATE media SET bytes=1500000, described='fixture', embedded=1")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// Each image has its display copy, so startup's sweep for missing ones finds nothing to make.
	err = data.db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT path FROM media WHERE kind='image'")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var path string
			if err := rows.Scan(&path); err != nil {
				return err
			}
			display := filepath.Join(data.dir, "studio", path+".display.webp")
			if err := os.MkdirAll(filepath.Dir(display), 0o700); err != nil {
				return err
			}
			if err := os.WriteFile(display, nil, 0o600); err != nil {
				return err
			}
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	var counts testsqlite.Counts
	runCtx, stop := context.WithCancel(ctx)
	exited := make(chan error, 1)
	go func() {
		exited <- serve(runCtx, cfg, func(ctx context.Context, path string) (*store.Store, error) {
			return testsqlite.Open(ctx, path, &counts)
		}, nil, listener)
	}()
	defer func() {
		stop()
		if err := <-exited; err != nil {
			t.Error(err)
		}
	}()
	startup, done := context.WithTimeout(ctx, 5*time.Second)
	err = ready(startup, cfg.Server.Address())
	done()
	if err != nil {
		t.Fatal(err)
	}
	// Startup runs the file reaper and restores Dream's persisted state.
	time.Sleep(time.Second)
	beforeQueries, beforeExecs := counts.Queries.Load(), counts.Execs.Load()
	if beforeQueries == 0 || beforeExecs == 0 {
		t.Fatal("the counting driver did not observe startup")
	}
	start := time.Now()
	timer := time.NewTimer(time.Minute)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	case <-timer.C:
	}
	queries, execs := counts.Queries.Load()-beforeQueries, counts.Execs.Load()-beforeExecs
	t.Logf("idle: %s, 10 active Dream accounts with full buffers, Taste enabled, client-free, %d queries and %d execs",
		time.Since(start).Round(time.Millisecond), queries, execs)
	if queries != 0 || execs != 0 {
		t.Errorf("idle server issued %d SQL statements", queries+execs)
	}
}
