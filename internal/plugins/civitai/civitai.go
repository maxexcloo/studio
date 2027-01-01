// Package civitai browses Civitai, brings its LoRAs, images and videos into Studio, keeps a person's likes in
// line with their Civitai account and posts their own work to it.
//
// Its parts are packages of their own, which this one makes and gives their routes, tools and tasks. Each
// imports only those before it, which TestPartsImportOnlyThoseBefore checks:
//
//   - migrations: Civitai's schema changes.
//   - site: asking Civitai, within its limits, with Studio's key or a person's, and fetching its pictures.
//   - madewith: how an image or video was made, read from what its post and file say.
//   - browse: models, images and videos, comments, creators and saved places, as an account may see them.
//   - saves: what a person likes, their lists, and what they import into the gallery.
//   - account: a person's own Civitai account, and keeping their lists and its collections in line.
//   - posts: posting a person's own pictures and clips to that account.
//   - loras: installing LoRAs, runs that wait for them, and looking for newer versions.
//
// The two tools that reach across parts, civitai and civitai_save, are here in tools.go; civitai_look is
// browse's, civitai_post posts' and civitai_install loras'. So is what a person hides, which internal/plugin keeps for every site.
package civitai

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/account"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/loras"
	"github.com/maxexcloo/studio/internal/plugins/civitai/migrations"
	"github.com/maxexcloo/studio/internal/plugins/civitai/posts"
	"github.com/maxexcloo/studio/internal/plugins/civitai/saves"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
)

type Plugin struct{}

func (Plugin) Description() string { return "Browses Civitai and imports models and media." }

// service is the plugin's parts, and the tasks they share.
type service struct {
	site    *site.Service
	browse  *browse.Service
	saves   *saves.Service
	account *account.Service
	posts   *posts.Service
	loras   *loras.Service
	// hiding keeps what each account hid from its listings.
	hiding   plugin.Hides
	wgMu     sync.Mutex
	stopping bool
	wg       sync.WaitGroup
}

func newService(deps plugin.Services, client *remote.Client, key string) *service {
	s := &service{site: site.New(deps, client, key)}
	s.browse = browse.New(deps, s.site)
	s.saves = saves.New(deps, s.site, s.browse)
	s.account = account.New(deps, s.site, s.goTask)
	s.site.Connected = s.account.Key
	s.posts = posts.New(deps, s.site, s.goTask)
	s.loras = loras.New(deps, s.site, s.browse, s.goTask)
	s.hiding = plugin.Hides{Services: deps, Source: "civitai", Table: "civitai_hides", Kinds: []string{"media", "model", "creator"},
		Changed: func(account int64, change plugin.HideChange) { hidesChanged.Publish(deps.Publish, account, change) }}
	return s
}

func (s *service) goTask(fn func()) {
	s.wgMu.Lock()
	defer s.wgMu.Unlock()
	if !s.stopping {
		s.wg.Go(fn)
	}
}

func (s *service) shutdown(ctx context.Context) {
	<-ctx.Done()
	s.wgMu.Lock()
	s.stopping = true
	s.wgMu.Unlock()
	s.wg.Wait()
}

type settings struct {
	URL          string `yaml:"url" doc:"The Civitai API Studio browses and imports from." default:"https://civitai.com/api/v1" app:"true"`
	KeyEnv       string `yaml:"api-key-env" doc:"Environment variable holding a Civitai API key." example:"STUDIO_CIVITAI_API_KEY"`
	UpdateChecks bool   `yaml:"update-checks" doc:"Checks Library LoRAs for new versions daily." default:"true" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if _, err := remote.New(cfg.URL, "", 20*time.Second); err != nil {
		return plugin.Contribution{}, fmt.Errorf("url: %w", err)
	}
	key, err := plugin.Env("api-key-env", cfg.KeyEnv)
	if err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.URL, key, 20*time.Second)
	if err != nil {
		return plugin.Contribution{}, fmt.Errorf("url: %w", err)
	}
	s := newService(deps, client, key)
	tasks := []func(context.Context){s.account.SyncHourly, s.loras.QueueRuns, s.shutdown}
	if cfg.UpdateChecks {
		tasks = append(tasks, s.loras.CheckDaily)
	}
	return plugin.Contribution{
		Init:       s.posts.Recover,
		Migrations: migrations.Files,
		Tasks:      tasks,
		Tools:      s.tools(),
		Installs:   &plugin.Installs{Civitai: s.loras.InstallLink},
		Saved:      s.saves.Saved,
		Connections: []plugin.Connection{{Name: "Civitai", URL: cfg.URL, Uses: "Models, Pictures & Imports", Key: cfg.KeyEnv,
			Settings: []string{"plugins.civitai.url"},
			Health:   func(ctx context.Context) error { return client.JSON(ctx, "GET", "/enums", nil, nil) }}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: plugin.Handle(s.browse.Models)}, {Method: "GET", Path: "/models/{id}", Handler: plugin.Handle(s.browse.Detail)},
			{Method: "GET", Path: "/media", Handler: plugin.Handle(s.browse.Browse)},
			{Method: "POST", Path: "/media/{id}/import", Handler: plugin.HandleStatus(201, s.saves.ImportMedia)},
			{Method: "GET", Path: "/media/{id}/metadata", Handler: plugin.Raw[browse.MediaRef, browse.MediaMetadata]("json", s.browse.MetadataRoute)},
			{Method: "GET", Path: "/thumb", Handler: plugin.Raw[site.ThumbQuery, plugin.File]("binary", s.site.Thumb)},
			{Method: "GET", Path: "/enums", Handler: plugin.Handle(s.browse.Enums)},
			{Method: "GET", Path: "/resources", Handler: plugin.Handle(s.browse.Resources)},
			{Method: "GET", Path: "/comments", Handler: plugin.Handle(s.browse.Comments)},
			{Method: "POST", Path: "/model-versions/{id}/install", Handler: plugin.HandleStatus(202, s.loras.Install)},
			{Method: "GET", Path: "/runs", Handler: plugin.Handle(s.loras.Runs)},
			{Method: "POST", Path: "/runs", Handler: plugin.HandleStatus(202, s.loras.RunWhenReady)},
			{Method: "DELETE", Path: "/runs/{id}", Handler: plugin.Handle(s.loras.CancelRun)},
			{Method: "POST", Path: "/updates/check", Handler: plugin.HandleStatus(202, s.loras.CheckNow)},
			{Method: "GET", Path: "/bookmarks", Handler: plugin.Handle(s.saves.Bookmarks)},
			{Method: "POST", Path: "/bookmarks", Handler: plugin.Handle(s.saves.ChangeBookmarks)},
			{Method: "POST", Path: "/lists", Handler: plugin.Handle(s.saves.CreateList)},
			{Method: "PUT", Path: "/lists/{id}", Handler: plugin.Handle(s.saves.RenameList)},
			{Method: "DELETE", Path: "/lists/{id}", Handler: plugin.Handle(s.saves.DeleteList)},
			{Method: "GET", Path: "/sync", Handler: plugin.Handle(s.account.Sync)}, {Method: "PUT", Path: "/sync", Handler: plugin.Handle(s.account.Connect)},
			{Method: "POST", Path: "/sync", Handler: plugin.HandleStatus(202, s.account.SyncNow)}, {Method: "DELETE", Path: "/sync", Handler: plugin.Handle(s.account.Disconnect)},
			{Method: "GET", Path: "/posts", Handler: plugin.Handle(s.posts.List)},
			{Method: "POST", Path: "/posts", Handler: plugin.HandleStatus(202, s.posts.Draft)},
			{Method: "GET", Path: "/posts/check", Handler: plugin.Handle(s.posts.Check)},
			{Method: "DELETE", Path: "/posts/{id}", Handler: plugin.Handle(s.posts.Delete)},
			{Method: "POST", Path: "/posts/{id}/publish", Handler: plugin.Handle(s.posts.PublishDraft)},
			{Method: "POST", Path: "/posts/{id}/refresh", Handler: plugin.Handle(s.posts.Refresh)},
			{Method: "GET", Path: "/places", Handler: plugin.Handle(s.browse.ListPlaces)},
			{Method: "PUT", Path: "/places/{kind}/{key}", Handler: plugin.Handle(s.browse.SavePlace)},
			{Method: "DELETE", Path: "/places/{kind}/{key}", Handler: plugin.Handle(s.browse.RemovePlace)},
			{Method: "GET", Path: "/creators/{username}", Handler: plugin.Handle(s.browse.Creator)},
			{Method: "GET", Path: "/hides", Handler: plugin.Handle(s.hiding.Listing)},
			{Method: "PUT", Path: "/hides/{kind}/{key}", Handler: plugin.Handle(s.hiding.Hide)},
			{Method: "DELETE", Path: "/hides/{kind}/{key}", Handler: plugin.Handle(s.hiding.Unhide)},
		},
	}, nil
}

var hidesChanged = events.Of[plugin.HideChange]("civitai.hides.changed")
