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
	"net/http"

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
	return db.MigratePlugin(ctx, "library", migrations())
}

type Plugin struct{}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

type library struct {
	plugin.Services
	adapterPaths map[string]string
}

type settings struct {
	AdapterPaths map[string]string `yaml:"adapter-paths" doc:"LoRA files by adapter ID, for adapters Radiance doesn't list; optional." example:"{example-adapter: /models/loras/example.safetensors}"`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(services plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	l := library{Services: services, adapterPaths: cfg.AdapterPaths}
	shared := &plugin.Library{Models: l.modelDefaults, People: l.peopleNames,
		Guides: func(ctx context.Context, a store.Account, model string) ([]string, error) {
			return GuideTexts(ctx, l.Store, a, model, "rewrite")
		}}
	var tasks []func(context.Context)
	if l.Agent != nil {
		shared.Download = l.download
		tasks = append(tasks, l.followRunning)
	}
	return plugin.Contribution{
		Migrations: migrations(), Init: l.seed, Prepare: l.prepare, Expand: l.expand,
		Library: shared, Tools: l.tools(), Tasks: tasks,
		Events: []string{"item.saved", "item.deleted", "proposal.changed", "adapter.changed", "lora.rated", "download", "file.removed", "fleet.changed"},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: l.models},
			{Method: "GET", Path: "/loras", Handler: l.loras},
			{Method: "POST", Path: "/loras/validate", Handler: l.validateLoras},
			{Method: "GET", Path: "/loras/info", Handler: l.adapterInfo},
			{Method: "GET", Path: "/loras/ratings", Handler: l.loraRatings},
			{Method: "PUT", Path: "/loras/ratings", Handler: l.loraRatings},
			{Method: "GET", Path: "/loras/usage", Handler: l.loraUsage},
			{Method: "POST", Path: "/loras/previews", Handler: l.previewAdapter},
			{Method: "POST", Path: "/loras/activation", Handler: l.changeAdapter},
			{Method: "DELETE", Path: "/loras/activation", Handler: l.changeAdapter},
			{Method: "GET", Path: "/files", Handler: l.files},
			{Method: "POST", Path: "/files", Handler: l.addFile},
			{Method: "DELETE", Path: "/files/{directory}/{name...}", Handler: l.removeFile},
			{Method: "PATCH", Path: "/files/{directory}/{name...}", Handler: l.renameFile},
			{Method: "POST", Path: "/checksums", Handler: l.checksum},
			{Method: "GET", Path: "/fleet", Handler: l.fleet},
			{Method: "PUT", Path: "/fleet/models/{name}", Handler: l.setFleetModel},
			{Method: "DELETE", Path: "/fleet/models/{name}", Handler: l.removeFleetModel},
			{Method: "POST", Path: "/radiance/models/{name}/{action}", Handler: l.modelAction},
			{Method: "POST", Path: "/radiance/reload", Handler: l.reloadRadiance},
			{Method: "DELETE", Path: "/downloads/{id}", Handler: l.cancelDownload},
			{Method: "GET", Path: "/guides/bound", Handler: l.guides},
			{Method: "POST", Path: "/imports/media/{id}/describe", Handler: l.describe},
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
			EXISTS(SELECT 1 FROM library_items)`).Scan(&seeded, &occupied); err != nil {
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
				if _, err := save(ctx, tx, entry); err != nil {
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
	Family   string                     `json:"family"`
	Defaults map[string]json.RawMessage `json:"defaults"`
}

// prepare fills in the model's defaults beneath the supplied settings, then expands people.
func (l library) prepare(ctx context.Context, account store.Account, job store.Job, params map[string]json.RawMessage) error {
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
		if settings.Kind == job.Kind {
			for key, value := range settings.Defaults {
				if _, set := params[key]; !set {
					params[key] = value
				}
			}
		}
	}
	// Mentions expand only when the job runs; this checks they fit, on a copy.
	return l.mentions(ctx, account, job, maps.Clone(params))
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

func respond(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, errInvalid):
		plugin.Problem(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, errConflict):
		plugin.Problem(w, http.StatusConflict, err.Error())
	case errors.Is(err, sql.ErrNoRows):
		plugin.Problem(w, http.StatusNotFound, "Library record not found")
	case errors.Is(err, store.ErrForbidden), errors.Is(err, store.ErrModelAccess), errors.As(err, new(store.FeatureError)):
		plugin.Problem(w, http.StatusForbidden, err.Error())
	default:
		plugin.Internal(w, err)
	}
	return false
}
