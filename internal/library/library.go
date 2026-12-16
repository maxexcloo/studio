package library

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql seeds.json
var contents embed.FS

// The seeds cover the Radiance model profile.
func migrations() fs.FS {
	files, _ := fs.Sub(contents, "migrations")
	return files
}

func Migrate(ctx context.Context, db *store.Store) error {
	if err := db.MigratePlugin(ctx, "library", migrations()); err != nil {
		return err
	}
	return dropLegacyStyleCopies(ctx, db)
}

// dropLegacyStyleCopies deletes the previous app's unedited copies of the built-in styles,
// imported as legacy:<built-in ID>, which listed each built-in twice under one name. A copy whose
// kind or instruction differs from its built-in stays.
func dropLegacyStyleCopies(ctx context.Context, db *store.Store) error {
	return db.Write(ctx, func(tx *sql.Tx) error {
		for _, style := range systemStyles {
			id := "legacy:" + style.ID
			res, err := tx.ExecContext(ctx, `DELETE FROM library_items WHERE kind='styles' AND id=?
				AND data->>'kind'=? AND data->>'instruction'=?`, id, style.Kind, style.Instruction)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n == 0 {
				continue
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM library_item_versions WHERE kind='styles' AND id=?
				AND NOT EXISTS (SELECT 1 FROM library_items WHERE kind='styles' AND id=?)`, id, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM library_proposals WHERE entry->>'kind'='styles'
				AND entry->>'id'=?`, id); err != nil {
				return err
			}
		}
		return nil
	})
}

// Plugin is Library, which every Studio runs, with the LoRA files Radiance doesn't list.
type Plugin struct{ AdapterPaths map[string]string }

type library struct {
	plugin.Services
	adapterPaths map[string]string
}

func (p Plugin) Configure(services plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	l := library{Services: services, adapterPaths: p.AdapterPaths}
	shared := &plugin.Library{}
	var tasks []func(context.Context)
	if l.Agent != nil {
		shared.Download = l.download
		tasks = append(tasks, l.followRunning, l.syncModels)
	}
	return plugin.Contribution{
		Migrations: migrations(), Init: l.seed, Prepare: l.prepare, Expand: l.expand,
		Library: shared, Tools: l.tools(), Tasks: tasks,
		Events: []string{"item.saved", "item.deleted", "proposal.changed", "adapter.changed", "lora.rated", "download", "file.removed", "fleet.changed"},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: l.models},
			{Method: "GET", Path: "/loras", Handler: l.loras},
			{Method: "GET", Path: "/loras/info", Handler: l.adapterInfo},
			{Method: "GET", Path: "/loras/ratings", Handler: l.loraRatings},
			{Method: "PUT", Path: "/loras/ratings", Handler: l.loraRatings},
			{Method: "GET", Path: "/loras/usage", Handler: l.loraUsage},
			{Method: "POST", Path: "/loras/activation", Handler: l.changeAdapter},
			{Method: "DELETE", Path: "/loras/activation", Handler: l.changeAdapter},
			{Method: "GET", Path: "/files", Handler: l.files},
			{Method: "POST", Path: "/files", Handler: l.addFile},
			{Method: "DELETE", Path: "/files/{directory}/{name...}", Handler: l.removeFile},
			{Method: "PATCH", Path: "/files/{directory}/{name...}", Handler: l.renameFile},
			{Method: "PUT", Path: "/files/{directory}/{name...}", Handler: l.uploadFile},
			{Method: "POST", Path: "/checksums", Handler: l.checksum},
			{Method: "GET", Path: "/fleet", Handler: l.fleet},
			{Method: "PUT", Path: "/fleet/models/{name}", Handler: l.setFleetModel},
			{Method: "DELETE", Path: "/fleet/models/{name}", Handler: l.removeFleetModel},
			{Method: "POST", Path: "/radiance/models/{name}/{action}", Handler: l.modelAction},
			{Method: "DELETE", Path: "/downloads/{id}", Handler: l.cancelDownload},
			{Method: "POST", Path: "/people/describe", Handler: l.personLooks},
			{Method: "POST", Path: "/people/ideas", Handler: l.personIdeas},
			{Method: "GET", Path: "/styles/{kind}", Handler: l.styles},
			{Method: "GET", Path: "/items/{kind}", Handler: l.list},
			{Method: "GET", Path: "/items/{kind}/{id...}", Handler: l.item},
			{Method: "PUT", Path: "/items/{kind}/{id...}", Handler: l.item},
			{Method: "DELETE", Path: "/items/{kind}/{id...}", Handler: l.item},
			{Method: "GET", Path: "/versions/{kind}/{id...}", Handler: l.versions},
			{Method: "POST", Path: "/versions/{kind}/{id...}", Handler: l.revert},
			{Method: "GET", Path: "/export/{kind}", Handler: l.export},
			{Method: "GET", Path: "/duplicates/{kind}", Handler: l.duplicates},
			{Method: "POST", Path: "/merge/{kind}", Handler: l.merge},
			{Method: "GET", Path: "/proposals", Handler: l.proposals},
			{Method: "POST", Path: "/proposals", Handler: l.proposals},
			{Method: "POST", Path: "/proposals/{id}/decision", Handler: l.decide},
		},
	}, nil
}

func (l library) seed(ctx context.Context) error {
	return l.Store.Write(ctx, func(tx *sql.Tx) error {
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
}

// prepare fills in the model's defaults beneath the supplied settings, then expands people.
func (l library) prepare(ctx context.Context, account store.Account, job *store.Job, params map[string]json.RawMessage) error {
	e, err := get(ctx, l.Store, 0, modelKind, job.Model)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil {
		if e.Uncensored && !account.Access.Features["uncensoredModels"] {
			return store.ErrModelAccess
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
	if route := job.Route(); route == "image" || route == "video" {
		if err := l.holdSteps(ctx, account, job.Model, route, params); err != nil {
			return err
		}
	}
	// Mentions expand only when the job runs; this checks they fit, on a copy.
	probe := *job
	probe.References = slices.Clone(job.References)
	return l.mentions(ctx, account, &probe, maps.Clone(params))
}

// holdSteps holds a model's steps to its card: a fixed schedule runs the one count, which the job
// omits, and a card's maximum caps the steps. A card that says neither leaves them as they are.
func (l library) holdSteps(ctx context.Context, account store.Account, model, route string, params map[string]json.RawMessage) error {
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

func (l library) changed(ctx context.Context, event string, e Entry) {
	payload := map[string]any{"id": e.ID, "kind": e.Kind, "version": e.Version}
	if e.Owner != 0 {
		l.Publish(e.Owner, event, payload)
		return
	}
	if accounts, err := l.Store.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, id := range accounts {
			l.Publish(id, event, payload)
		}
	}
}
