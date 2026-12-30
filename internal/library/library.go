package library

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// The seeds cover the Radiance model profile.
//
//go:embed migrations/*.sql seeds.json
var contents embed.FS

func migrations() fs.FS {
	files, _ := fs.Sub(contents, "migrations")
	return files
}

func Migrate(ctx context.Context, db *store.Store) error {
	if err := db.MigratePlugin(ctx, "library", migrations()); err != nil {
		return err
	}
	return seedTemplates(ctx, db)
}

// Plugin is Library, which every Studio runs, with the LoRA files Radiance doesn't list.
type Plugin struct{ AdapterPaths map[string]string }

// Core makes Library part of every Studio rather than a plugin.
func (Plugin) Core() bool { return true }

type bgTasks struct {
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
}

type library struct {
	plugin.Services
	adapterPaths map[string]string
	// titles are the names of what the downloads Studio started bring, by download ID, from their
	// source's metadata, until a Library record names them.
	titles *sync.Map
	// following holds the IDs of the downloads being followed, so none is followed twice.
	following *sync.Map
	// hub is Hugging Face's API, which New's search reads.
	hub *remote.Client
	bg  *bgTasks
	// loaded is the version of the fleet file Radiance runs with, as far as Studio knows.
	loaded *atomic.Value
	// installed is studio-agent's listing, kept briefly for the LoRA list.
	installed *keptListing
}

func (l library) goTask(fn func()) {
	if l.bg == nil {
		go fn()
		return
	}
	l.bg.mu.Lock()
	defer l.bg.mu.Unlock()
	if !l.bg.stopping {
		l.bg.wg.Go(fn)
	}
}

func (l library) shutdown(ctx context.Context) {
	<-ctx.Done()
	l.bg.mu.Lock()
	l.bg.stopping = true
	l.bg.mu.Unlock()
	l.bg.wg.Wait()
}

// offering is what Library offers the rest of Studio (domains.Library).
type offering struct{ l library }

// Download starts a file download where Studio has studio-agent, which callers check first with
// MayManageFiles.
func (o offering) Download(ctx context.Context, request agent.Request) (agent.Download, error) {
	if o.l.Agent == nil {
		return agent.Download{}, plugin.Refuse(http.StatusServiceUnavailable, "Model downloads are unavailable")
	}
	return o.l.download(ctx, request)
}

func (o offering) Export(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	o.l.export(w, r, a)
}

func (p Plugin) Configure(services plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	hub, err := remote.New("https://huggingface.co", "", 20*time.Second)
	if err != nil {
		return plugin.Contribution{}, err
	}
	l := library{Services: services, adapterPaths: p.AdapterPaths, titles: &sync.Map{}, following: &sync.Map{}, hub: hub, bg: &bgTasks{}, loaded: &atomic.Value{}, installed: &keptListing{}}
	tasks := []func(context.Context){l.normaliseOnStart, l.shutdown}
	if l.Agent != nil {
		tasks = append(tasks, l.followRunning, l.followLoras, l.syncModels)
	}
	return plugin.Contribution{
		Migrations: migrations(), Init: l.seed, Prepare: l.prepare, Expand: l.expand,
		Offers: domains.Offers{Library: offering{l}}, Tools: l.tools(), Tasks: tasks,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: plugin.Handle(l.models)},
			{Method: "GET", Path: "/loras", Handler: plugin.Handle(l.loras)},
			{Method: "GET", Path: "/loras/info", Handler: plugin.Handle(l.adapterInfo)},
			{Method: "GET", Path: "/loras/usage", Handler: plugin.Handle(l.loraUsage)},
			{Method: "GET", Path: "/recipes", Handler: plugin.Handle(l.recipes)},
			{Method: "PUT", Path: "/recipes", Handler: plugin.Handle(l.saveRecipe)},
			{Method: "DELETE", Path: "/recipes", Handler: plugin.Handle(l.deleteRecipe)},
			{Method: "POST", Path: "/loras/activation", Handler: plugin.Handle(l.loadAdapter)},
			{Method: "DELETE", Path: "/loras/activation", Handler: plugin.Handle(l.unloadAdapter)},
			{Method: "GET", Path: "/files", Handler: plugin.Handle(l.files)},
			{Method: "GET", Path: "/downloads", Handler: plugin.Handle(l.downloads)},
			{Method: "POST", Path: "/files", Handler: plugin.HandleStatus(http.StatusAccepted, l.addFile)},
			{Method: "POST", Path: "/install", Handler: plugin.HandleStatus(http.StatusAccepted, l.install)},
			{Method: "GET", Path: "/huggingface", Handler: plugin.Handle(l.searchHub)},
			{Method: "GET", Path: "/huggingface/files", Handler: plugin.Handle(l.hubRepoFiles)},
			{Method: "DELETE", Path: "/files/{directory}/{name...}", Handler: plugin.Handle(l.removeFile)},
			{Method: "PATCH", Path: "/files/{directory}/{name...}", Handler: plugin.Handle(l.renameFile)},
			{Method: "PUT", Path: "/files/{directory}/{name...}", Handler: plugin.Raw[fileUpload, agent.File]("json", l.uploadFile)},
			{Method: "POST", Path: "/moves", Handler: plugin.HandleStatus(http.StatusAccepted, l.moveFile)},
			{Method: "POST", Path: "/checksums", Handler: plugin.Handle(l.checksum)},
			{Method: "POST", Path: "/fill/loras/{id...}", Handler: plugin.Handle(l.fill)},
			{Method: "POST", Path: "/reviewed/{kind}/{id...}", Handler: plugin.Handle(l.markReviewed)},
			{Method: "GET", Path: "/fleet", Handler: plugin.Handle(l.fleet)},
			{Method: "GET", Path: "/fleet/config", Handler: plugin.Handle(l.fleetConfig)},
			{Method: "PUT", Path: "/fleet/config", Handler: plugin.Handle(l.saveFleetConfig)},
			{Method: "GET", Path: "/fleet/suggest", Handler: plugin.Handle(l.suggestFleet)},
			{Method: "PUT", Path: "/fleet/models/{name}", Handler: plugin.Handle(l.setFleetModel)},
			{Method: "DELETE", Path: "/fleet/models/{name}", Handler: plugin.Handle(l.removeFleetModel)},
			{Method: "POST", Path: "/radiance/reload", Handler: plugin.Handle(l.reloadRadiance)},
			{Method: "POST", Path: "/radiance/models/{name}/{action}", Handler: plugin.Handle(l.modelAction)},
			{Method: "DELETE", Path: "/downloads/{id}", Handler: plugin.Handle(l.cancelDownload)},
			{Method: "GET", Path: "/templates/{kind}", Handler: plugin.Handle(l.templates)},
			{Method: "POST", Path: "/templates/restore/{id}", Handler: plugin.Handle(l.restoreTemplate)},
			{Method: "GET", Path: "/items/{kind}", Handler: plugin.Handle(l.list)},
			{Method: "GET", Path: "/items/{kind}/{id...}", Handler: plugin.Handle(l.item)},
			{Method: "PUT", Path: "/items/{kind}/{id...}", Handler: plugin.Raw[recordForm, Entry]("json", l.putItem)},
			{Method: "DELETE", Path: "/items/{kind}/{id...}", Handler: plugin.Handle(l.deleteItem)},
			{Method: "GET", Path: "/versions/{kind}/{id...}", Handler: plugin.Handle(l.versions)},
			{Method: "GET", Path: "/export/{kind}", Handler: plugin.Raw[collection, exported]("json", l.export)},
			{Method: "GET", Path: "/duplicates/{kind}", Handler: plugin.Handle(l.duplicates)},
			{Method: "POST", Path: "/merge/{kind}", Handler: plugin.Handle(l.merge)},
			{Method: "GET", Path: "/normalise", Handler: plugin.Handle(l.previewNormalise)},
			{Method: "POST", Path: "/normalise", Handler: plugin.Handle(l.applyNormalise)},
		},
	}, nil
}

func (l library) seed(ctx context.Context) error {
	return Seed(ctx, l.Store)
}

// Seed populates built-in templates and initial model records once on a migrated store.
func Seed(ctx context.Context, db *store.Store) error {
	if err := seedTemplates(ctx, db); err != nil {
		return err
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		var seeded, occupied bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM library_seeded),
			EXISTS(SELECT 1 FROM library_items WHERE kind=?)`, modelKind).Scan(&seeded, &occupied); err != nil {
			return err
		}
		if seeded {
			return nil
		}
		if !occupied {
			raw, err := contents.ReadFile("seeds.json")
			if err != nil {
				return err
			}
			var builtins []Entry
			if err := json.Unmarshal(raw, &builtins); err != nil {
				return err
			}
			for _, entry := range builtins {
				if entry.Uncensored {
					return fmt.Errorf("uncensored Library seed %s", entry.ID)
				}
				entry.Review = true
				if _, err := save(ctx, tx, entry, 0); err != nil {
					return err
				}
			}
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO library_seeded VALUES (1)")
		return err
	})
}

type modelData struct {
	Kind     string                     `json:"kind"`
	Defaults map[string]json.RawMessage `json:"defaults"`
	// Fallback is the local model a cloud model's work moves to; empty leaves the choice to Studio.
	Fallback string `json:"fallback"`
	// Speed is the class people choose the model by, fast or quality, over its card's.
	Speed string `json:"speed"`
	// Enabled is false for a model turned off: choosers and Studio's own choices leave it out.
	Enabled *bool `json:"enabled"`
	// UncensoredVersion is the model that stands in for it where an account prefers uncensored ones.
	UncensoredVersion string `json:"uncensoredVersion"`
	// Dream is Use in Dream; unset, a local model joins in and a cloud one doesn't.
	Dream *bool `json:"dream"`
}

// ModelFallback is the local model a cloud model's Library record names for its work that can't
// run in the cloud, or "" where it names none.
func ModelFallback(ctx context.Context, db *store.Store, model string) string {
	e, err := get(ctx, db, 0, modelKind, model)
	var settings modelData
	if err != nil || json.Unmarshal(e.Data, &settings) != nil {
		return ""
	}
	return settings.Fallback
}

// prepare fills in the model's defaults beneath the supplied settings.
func (l library) prepare(ctx context.Context, account accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	e, err := get(ctx, l.Store, 0, modelKind, job.Model)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil {
		if e.Uncensored && !account.Access.Features["uncensoredModels"] {
			return accounts.ErrModelAccess
		}
		var settings modelData
		if err := json.Unmarshal(e.Data, &settings); err != nil {
			return err
		}
		if settings.Kind == job.Route() {
			for key, value := range settings.Defaults {
				// A video's target frames it, which Radiance refuses beside a size.
				if _, set := params[key]; !set && (key != "size" || params["target"] == nil) {
					params[key] = value
				}
			}
		}
	}
	if named := provenance.LoRAsOf(params); len(named) > 0 {
		restricted, err := RestrictedLoRAs(ctx, l.Store, account)
		if err != nil {
			return err
		}
		for _, lora := range named {
			if restricted[lora.Name] {
				return failures.FieldError{Field: "request.loras", Err: accounts.FeatureError("uncensoredModels")}
			}
		}
	}
	if route := job.Route(); route == "image" || route == "video" {
		return l.holdSteps(ctx, account, job.Model, route, params)
	}
	return nil
}

// holdSteps holds a model's steps to its card: a fixed schedule runs the one count, which the job
// omits, and a card's maximum caps the steps. A card that says neither leaves them as they are.
func (l library) holdSteps(ctx context.Context, account accounts.Account, model, route string, params map[string]json.RawMessage) error {
	models, err := l.Radiance.Catalogue(ctx, l.Store, account)
	if err != nil {
		return err
	}
	for _, m := range models {
		if m.ID != model {
			continue
		}
		fixed, most := m.Capabilities.ImageFixedSteps, 0
		if route == "video" {
			fixed, most = m.Capabilities.VideoFixedSteps, m.Capabilities.VideoMaxSteps
		}
		var steps int
		_ = json.Unmarshal(params["num_inference_steps"], &steps)
		switch {
		case fixed > 0:
			delete(params, "num_inference_steps")
		case most > 0 && steps > most:
			params["num_inference_steps"], _ = json.Marshal(most)
		}
	}
	return nil
}

type itemChange struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Version int64  `json:"version"`
}

var (
	adapterChanged = events.Of[radiance.AdapterAction]("library.adapter.changed")
	downloadMoved  = events.Of[titledDownload]("library.download")
	fileGone       = events.Of[folderFile]("library.file.removed")
	fleetReloaded  = events.Of[struct{}]("library.fleet.changed")
	itemDeleted    = events.Of[itemChange]("library.item.deleted")
	itemSaved      = events.Of[itemChange]("library.item.saved")
)

func (l library) changed(ctx context.Context, event events.Kind[itemChange], e Entry) {
	if e.Owner == 0 && (e.Kind == modelKind || e.Kind == "loras") {
		l.Store.Models.NamesChanged()
		tidyCtx := l.Context
		if tidyCtx == nil {
			tidyCtx = context.WithoutCancel(ctx)
		}
		l.goTask(func() { l.tidy(tidyCtx) })
	}
	payload := itemChange{e.ID, e.Kind, e.Version}
	if e.Owner != 0 {
		event.Publish(l.Publish, e.Owner, payload)
		return
	}
	if accounts, err := l.Store.Accounts.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, id := range accounts {
			event.Publish(l.Publish, id, payload)
		}
	}
}
