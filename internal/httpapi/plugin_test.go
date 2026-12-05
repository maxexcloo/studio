package httpapi_test

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

type examplePlugin struct{}

func (examplePlugin) Configure(s plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	message, _ := settings["message"].(string)
	call := func(ctx context.Context, _ store.Account, _ json.RawMessage) (any, error) {
		var value string
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT value FROM example_greeting").Scan(&value)
		})
		return value + " " + message, err
	}
	return plugin.Contribution{
		Migrations: fstest.MapFS{"001_greeting.sql": {Data: []byte(`
			CREATE TABLE example_greeting (value TEXT);
			INSERT INTO example_greeting VALUES ('hello');
		`)}},
		SettingsSchema: json.RawMessage(`{"type":"object","properties":{"message":{"type":"string"}}}`),
		Events:         []string{"ready"},
		Jobs:           map[string]queue.Provider{"sample": exampleJob{}},
		Tasks: []func(context.Context){func(ctx context.Context) {
			_ = s.Publish(1, "ready", message)
			<-ctx.Done()
		}},
		Tools: map[string]plugin.Tool{"greet": {Description: "Read a greeting", InputSchema: json.RawMessage(`{"type":"object"}`), Call: call}},
		Routes: []plugin.Route{{Method: "GET", Path: "/greeting", Handler: func(w http.ResponseWriter, r *http.Request, a store.Account) {
			value, err := call(r.Context(), a, nil)
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			fmt.Fprint(w, value)
		}}},
	}, nil
}

type exampleJob struct{}

func (exampleJob) Run(ctx context.Context, _ store.Job, r *queue.Reporter) error {
	return r.Save(ctx, media.Input{
		Record: store.Media{Kind: "image", Width: 1, Height: 1, MIME: "image/png", Params: json.RawMessage("{}")},
		Body:   io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(png))),
	})
}

func (exampleJob) Cancel(context.Context, store.Job) error { return nil }

func TestPluginContributions(t *testing.T) {
	fakeFFmpeg(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hub := events.New()
	cfg := map[string]config.Plugin{"example": {Enabled: true, Settings: map[string]any{"message": "Studio"}}, "unregistered": {Enabled: false}}
	factories := map[string]plugin.Plugin{"example": examplePlugin{}}
	enabled, err := plugin.Load(ctx, factories, cfg, plugin.Services{Store: db}, hub)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := plugin.Load(ctx, factories, cfg, plugin.Services{Store: db}, hub); err != nil {
		t.Fatalf("plugin migration was reapplied: %v", err)
	}
	part := enabled["example"]
	if !json.Valid(part.SettingsSchema) || len(enabled) != 1 {
		t.Fatal("plugin settings or enablement were lost")
	}
	services, err := auth.New(ctx, db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	files, err := media.New(filepath.Join(dir, "media"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	providers := make(map[string]queue.Provider)
	plugin.AddProviders(providers, enabled)
	jobs := queue.New(ctx, db, files, hub, providers)
	defer func() {
		cancel()
		jobs.Wait()
	}()
	api := httpapi.API{Auth: services, DB: db, Events: hub, Media: files, Queue: jobs, Plugins: enabled}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	defer server.CloseClientConnections()
	f := fixture{url: server.URL, client: &http.Client{Timeout: 10 * time.Second}}
	res := request(t, f, "GET", "/api/plugins/example/greeting", "", nil, 200)
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	value, err := part.Tools["greet"].Call(ctx, store.Account{ID: 1}, nil)
	if err != nil || value != "hello Studio" || string(body) != value {
		t.Fatalf("unexpected plugin greeting: route=%q, tool=%v, error=%v", body, value, err)
	}
	stream := stream(t, f, "")
	taskDone := make(chan struct{})
	go func() {
		defer close(taskDone)
		part.Tasks[0](ctx)
	}()
	defer func() { cancel(); <-taskDone }()
	eventOf(t, stream, "example.ready")
	job := submit(t, f, "example.sample")
	done := eventOf(t, stream, "job.done")
	var result store.Job
	if err := json.Unmarshal(done.data, &result); err != nil || result.ID != job.ID || len(result.ResultIDs) != 1 {
		t.Fatalf("unexpected plugin job: %s", done.data)
	}
}
