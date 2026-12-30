// Package library is the models, LoRAs, templates and guides Studio keeps records of, and the files and fleet
// behind them. It is part of every Studio, not a plugin, and imports none.
//
// Its parts are packages of their own, which this one makes and gives their routes, tools and tasks.
// Each imports only those before it, which TestPartsImportOnlyThoseBefore checks:
//
//   - migrations: Library's schema changes.
//   - writer: the words that go with a template, a model or a LoRA's details to a text model.
//   - records: a record as it is stored, its versions and its review.
//   - references: keeping what stored data calls a model or LoRA in line with what it is called now.
//   - core: what several parts work with and none owns.
//   - guides: prompting guides, by model.
//   - templates: templates, and the built-in ones a Studio starts with.
//   - modelrecords: what records say of models over Radiance's cards.
//   - loras: what each LoRA is for, who may use it and whether it is installed.
//   - recipes: saved combinations of a model, LoRAs and settings.
//   - preparing: what Library adds to a job.
//   - fleet: Radiance's fleet file and its models.
//   - details: filling in a LoRA's record.
//   - files: model and LoRA files, their downloads, and what follows when one lands.
//   - collections: a kind's records as people and models list, read and change them.
//
// The rest of Studio uses this package, records and those from guides to recipes; the others are Library's own.
package library

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/library/collections"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/details"
	"github.com/maxexcloo/studio/internal/library/files"
	"github.com/maxexcloo/studio/internal/library/fleet"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/migrations"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/preparing"
	"github.com/maxexcloo/studio/internal/library/recipes"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// The seeds cover the Radiance model profile.
//
//go:embed seeds.json
var contents embed.FS

// Migrate brings Library's tables up to date, and its built-in templates.
func Migrate(ctx context.Context, db *store.Store) error {
	if err := db.MigratePlugin(ctx, "library", migrations.Files); err != nil {
		return err
	}
	return templates.Seed(ctx, db)
}

// Plugin is Library, which every Studio runs, with the LoRA files Radiance doesn't list.
type Plugin struct{ AdapterPaths map[string]string }

// Core makes Library part of every Studio rather than a plugin.
func (Plugin) Core() bool { return true }

type library struct {
	*core.Service
	templates   *templates.Service
	models      *modelrecords.Service
	loras       *loras.Service
	recipes     *recipes.Service
	preparing   *preparing.Service
	fleet       *fleet.Service
	details     *details.Service
	files       *files.Service
	collections *collections.Service
}

func newLibrary(services plugin.Services, adapterPaths map[string]string, hub *remote.Client) library {
	c := core.New(services)
	l := library{Service: c, templates: templates.New(c), models: modelrecords.New(c), loras: loras.New(c, adapterPaths),
		recipes: recipes.New(c), preparing: preparing.New(c), details: details.New(c)}
	l.fleet = fleet.New(c, l.loras)
	l.files = files.New(c, l.fleet, l.details, hub)
	l.collections = collections.New(c, l.templates, l.loras, l.details, l.files)
	return l
}

// offering is what Library offers the rest of Studio (domains.Library).
type offering struct{ l library }

// Download starts a file download where Studio has studio-agent, which callers check first with
// MayManageFiles.
func (o offering) Download(ctx context.Context, request agent.Request) (agent.Download, error) {
	if o.l.Agent == nil {
		return agent.Download{}, plugin.Refuse(http.StatusServiceUnavailable, "Model downloads are unavailable")
	}
	return o.l.files.Download(ctx, request)
}

func (o offering) Export(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	o.l.collections.Export(w, r, a)
}

func (p Plugin) Configure(services plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	hub, err := remote.New("https://huggingface.co", "", 20*time.Second)
	if err != nil {
		return plugin.Contribution{}, err
	}
	l := newLibrary(services, p.AdapterPaths, hub)
	tasks := []func(context.Context){l.References.TidyOnStart, l.Shutdown}
	if l.Agent != nil {
		tasks = append(tasks, l.files.FollowRunning, l.files.FollowLoras, l.fleet.Sync)
	}
	return plugin.Contribution{
		Migrations: migrations.Files, Init: l.seed, Prepare: l.preparing.Prepare, Expand: l.preparing.Expand,
		Offers: domains.Offers{Library: offering{l}}, Tools: l.tools(), Tasks: tasks,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: plugin.Handle(l.models.List)},
			{Method: "GET", Path: "/loras", Handler: plugin.Handle(l.loras.List)},
			{Method: "GET", Path: "/loras/info", Handler: plugin.Handle(l.loras.Info)},
			{Method: "GET", Path: "/loras/usage", Handler: plugin.Handle(l.loras.Usage)},
			{Method: "GET", Path: "/recipes", Handler: plugin.Handle(l.recipes.List)},
			{Method: "PUT", Path: "/recipes", Handler: plugin.Handle(l.recipes.Save)},
			{Method: "DELETE", Path: "/recipes", Handler: plugin.Handle(l.recipes.Delete)},
			{Method: "POST", Path: "/loras/activation", Handler: plugin.Handle(l.loras.LoadAdapter)},
			{Method: "DELETE", Path: "/loras/activation", Handler: plugin.Handle(l.loras.UnloadAdapter)},
			{Method: "GET", Path: "/files", Handler: plugin.Handle(l.files.List)},
			{Method: "GET", Path: "/downloads", Handler: plugin.Handle(l.files.Downloads)},
			{Method: "POST", Path: "/files", Handler: plugin.HandleStatus(http.StatusAccepted, l.files.Add)},
			{Method: "POST", Path: "/install", Handler: plugin.HandleStatus(http.StatusAccepted, l.files.Install)},
			{Method: "GET", Path: "/huggingface", Handler: plugin.Handle(l.files.SearchHub)},
			{Method: "GET", Path: "/huggingface/files", Handler: plugin.Handle(l.files.HubFiles)},
			{Method: "DELETE", Path: "/files/{directory}/{name...}", Handler: plugin.Handle(l.files.Remove)},
			{Method: "PATCH", Path: "/files/{directory}/{name...}", Handler: plugin.Handle(l.files.Rename)},
			{Method: "PUT", Path: "/files/{directory}/{name...}", Handler: plugin.Raw[files.FileUpload, agent.File]("json", l.files.Upload)},
			{Method: "POST", Path: "/moves", Handler: plugin.HandleStatus(http.StatusAccepted, l.files.Move)},
			{Method: "POST", Path: "/checksums", Handler: plugin.Handle(l.files.Checksum)},
			{Method: "POST", Path: "/fill/loras/{id...}", Handler: plugin.Handle(l.details.Fill)},
			{Method: "POST", Path: "/reviewed/{kind}/{id...}", Handler: plugin.Handle(l.collections.MarkReviewed)},
			{Method: "GET", Path: "/fleet", Handler: plugin.Handle(l.fleet.List)},
			{Method: "GET", Path: "/fleet/config", Handler: plugin.Handle(l.fleet.Config)},
			{Method: "PUT", Path: "/fleet/config", Handler: plugin.Handle(l.fleet.SaveConfig)},
			{Method: "GET", Path: "/fleet/suggest", Handler: plugin.Handle(l.fleet.Suggest)},
			{Method: "PUT", Path: "/fleet/models/{name}", Handler: plugin.Handle(l.fleet.SetModel)},
			{Method: "DELETE", Path: "/fleet/models/{name}", Handler: plugin.Handle(l.fleet.RemoveModel)},
			{Method: "POST", Path: "/radiance/reload", Handler: plugin.Handle(l.fleet.ReloadRadiance)},
			{Method: "POST", Path: "/radiance/models/{name}/{action}", Handler: plugin.Handle(l.fleet.ModelAction)},
			{Method: "DELETE", Path: "/downloads/{id}", Handler: plugin.Handle(l.files.Cancel)},
			{Method: "GET", Path: "/templates/{kind}", Handler: plugin.Handle(l.templates.List)},
			{Method: "POST", Path: "/templates/restore/{id}", Handler: plugin.Handle(l.templates.Restore)},
			{Method: "GET", Path: "/items/{kind}", Handler: plugin.Handle(l.collections.List)},
			{Method: "GET", Path: "/items/{kind}/{id...}", Handler: plugin.Handle(l.collections.Item)},
			{Method: "PUT", Path: "/items/{kind}/{id...}", Handler: plugin.Raw[collections.RecordForm, records.Entry]("json", l.collections.Put)},
			{Method: "DELETE", Path: "/items/{kind}/{id...}", Handler: plugin.Handle(l.collections.Delete)},
			{Method: "GET", Path: "/versions/{kind}/{id...}", Handler: plugin.Handle(l.collections.Versions)},
			{Method: "GET", Path: "/export/{kind}", Handler: plugin.Raw[core.Collection, collections.Exported]("json", l.collections.Export)},
			{Method: "GET", Path: "/duplicates/{kind}", Handler: plugin.Handle(l.collections.Duplicates)},
			{Method: "POST", Path: "/merge/{kind}", Handler: plugin.Handle(l.collections.Merge)},
			{Method: "GET", Path: "/normalise", Handler: plugin.Handle(l.References.Preview)},
			{Method: "POST", Path: "/normalise", Handler: plugin.Handle(l.References.Apply)},
		},
	}, nil
}

func (l library) seed(ctx context.Context) error {
	return Seed(ctx, l.Store)
}

// Seed populates built-in templates and initial model records once on a migrated store.
func Seed(ctx context.Context, db *store.Store) error {
	if err := templates.Seed(ctx, db); err != nil {
		return err
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		var seeded, occupied bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM library_seeded),
			EXISTS(SELECT 1 FROM library_items WHERE kind=?)`, records.ModelKind).Scan(&seeded, &occupied); err != nil {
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
			var builtins []records.Entry
			if err := json.Unmarshal(raw, &builtins); err != nil {
				return err
			}
			for _, entry := range builtins {
				if entry.Uncensored {
					return fmt.Errorf("uncensored Library seed %s", entry.ID)
				}
				entry.Review = true
				if _, err := records.Save(ctx, tx, entry, 0); err != nil {
					return err
				}
			}
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO library_seeded VALUES (1)")
		return err
	})
}

func (l library) tools() map[string]plugin.Tool {
	tools := map[string]plugin.Tool{}
	for _, part := range []map[string]plugin.Tool{l.collections.Tools(), l.recipes.Tools(), l.loras.Tools(), l.fleet.Tools(), l.files.Tools()} {
		maps.Copy(tools, part)
	}
	return tools
}
