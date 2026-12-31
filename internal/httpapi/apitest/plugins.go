package apitest

import (
	"context"
	"maps"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// SwitchesOn runs every background task, as Studio does by default.
var SwitchesOn = config.Background{Captions: true, Titles: true, Embeddings: true, DreamReviews: true, DreamProposals: true}

// PluginStudio starts a Studio with the registered plugins, turned on or off by flags, asking url as Radiance.
func PluginStudio(t *testing.T, url string, registered map[string]plugin.Plugin, flags map[string]config.Plugin, options ...func(*plugin.Services)) Fixture {
	t.Helper()
	return PluginStudioIn(t, t.TempDir(), url, registered, flags, options...)
}

// PluginStudioIn is PluginStudio keeping its data in dir, so a second Studio can start on it.
func PluginStudioIn(t *testing.T, dir, url string, registered map[string]plugin.Plugin, flags map[string]config.Plugin, options ...func(*plugin.Services)) Fixture {
	t.Helper()
	// The assistant and Library run in every Studio, as main adds them.
	registered["assistant"] = assistant.Plugin{}
	if _, ok := registered["library"]; !ok {
		registered["library"] = library.Plugin{}
	}
	// Studio fills each plugin setting left unset with its default, as main does.
	for _, s := range config.Settings(plugin.SettingTypes(registered)) {
		id, key, _ := strings.Cut(strings.TrimPrefix(s.Key, "plugins."), ".")
		cfg, ok := flags[id]
		if !ok || s.Default == nil || key == "enabled" || strings.Contains(key, ".") {
			continue
		}
		if cfg.Settings == nil {
			cfg.Settings = map[string]any{}
		}
		if _, set := cfg.Settings[key]; !set {
			cfg.Settings[key] = s.Default
		}
		flags[id] = cfg
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	var enabledIDs []string
	for _, id := range slices.Sorted(maps.Keys(registered)) {
		if id == "assistant" || id == "library" || flags[id].Enabled {
			enabledIDs = append(enabledIDs, id)
		}
	}
	key := strings.Join(enabledIDs, ",")
	db, err := testsqlite.OpenLayered(ctx, filepath.Join(dir, "studio.sqlite"), libraryLayer, testsqlite.Layer{Key: key, Migrate: func(ctx context.Context, db *store.Store) error {
		if err := library.Seed(ctx, db); err != nil {
			return err
		}
		return plugin.Migrate(ctx, db, registered, flags, plugin.Services{Store: db, Models: config.Models{Embedding: radiancefake.EmbedModel}})
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	authn, err := auth.New(ctx, db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	// Without Chat, a fixture's Radiance seldom writes, so its jobs run as typed unless they name an Enhance.
	if !flags["chat"].Enabled {
		if _, err := db.Settings.PatchPreferences(ctx, 1, settings.Preferences{Enhance: "off"}); err != nil {
			t.Fatal(err)
		}
	}
	client := radiance.New(url, "fake-secret")
	jobsProviders := provider.Radiance(db, files, client, 20*time.Millisecond)
	jobsProviders["upscale"] = provider.NewUpscale(db, files, client, 20*time.Millisecond)
	jobs := queue.New(ctx, db, files, hub, jobsProviders)
	server := httptest.NewUnstartedServer(nil)
	origin := "http://" + server.Listener.Addr().String()
	services := plugin.Services{Ideas: ideas.NewMemory(), Store: db, Radiance: client, Background: upkeep.New(client.FleetLoad, upkeep.Window{}, 6000), Queue: jobs, Media: files, PublicURL: origin, Assistant: &choosing.Assistant{Presets: db.Settings.Preset, LocalChat: choosing.LocalChat(client, db.Models)},
		Models: config.Models{Embedding: radiancefake.EmbedModel}, Switches: SwitchesOn, Admin: &plugin.Admin{}}
	for _, option := range options {
		option(&services)
	}
	db.Models.SetRoles(models.Roles(services.Models))
	enabled, err := plugin.Load(ctx, registered, flags, services, hub, httpapi.Tools)
	if err != nil {
		t.Fatal(err)
	}
	if cloud := enabled["cloud"].Cloud; cloud != nil {
		services.Assistant.CloudChat, services.Assistant.CloudModels = cloud.Chat, cloud.Models
		client.Gateway = cloud.Gateway
	}
	jobs.SetPrepare(enabled["library"].Prepare, enabled["assistant"].Prepare)
	jobs.SetExpand(enabled["assistant"].Expand, enabled["library"].Expand)
	plugin.AddProviders(jobsProviders, enabled)
	var tasks sync.WaitGroup
	for _, part := range enabled {
		for _, task := range part.Tasks {
			tasks.Go(func() { task(ctx) })
		}
	}
	stop := sync.OnceFunc(func() { cancel(); tasks.Wait(); jobs.Wait() })
	t.Cleanup(stop)
	api := httpapi.API{DB: db, Auth: authn, Events: hub, Media: files, Queue: jobs, Radiance: client, Plugins: enabled, PublicURL: origin, Version: "fixture"}
	*services.Admin = api.Admin()
	server.Config.Handler = api.Handler()
	server.Start()
	t.Cleanup(func() { server.CloseClientConnections(); server.Close() })
	f := Fixture{URL: server.URL, Client: NewClient(server), Stop: stop, DB: db, Files: files, Queue: jobs, api: api}
	Request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	return f
}
