// Package modelrecords is what Library's records say of models over Radiance's cards: their names, families,
// defaults, capabilities and strengths, the model that takes over a cloud one's work and the one that stands
// in for it uncensored. It isn't called models, as the store's package of what Studio knows of models is.
package modelrecords

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Service lists models for the people who ask.
type Service struct{ *core.Service }

func New(c *core.Service) *Service { return &Service{c} }

// Data is what a model's record says of it.
type Data struct {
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

// Fallback is the local model a cloud model's Library record names for its work that can't
// run in the cloud, or "" where it names none.
func Fallback(ctx context.Context, db *store.Store, model string) string {
	e, err := records.Get(ctx, db, 0, records.ModelKind, model)
	var settings Data
	if err != nil || json.Unmarshal(e.Data, &settings) != nil {
		return ""
	}
	return settings.Fallback
}

// Capabilities are what Studio can send to each model, by model ID, adjusted for the Library.
func Capabilities(ctx context.Context, db *store.Store, models []radiance.Model) (map[string]capability.Set, error) {
	defaults, err := Defaults(ctx, db)
	if err != nil {
		return nil, err
	}
	promptings, err := db.Models.Promptings(ctx)
	if err != nil {
		return nil, err
	}
	out := make(map[string]capability.Set, len(models))
	for _, m := range models {
		out[m.ID] = capability.ModelCapabilities(m).WithLibrary(m, defaults[m.ID].Guidance, defaults[m.ID].Steps, defaults[m.ID].Size, defaults[m.ID].Speed)
		if c := out[m.ID]; c.Kind == "video" {
			c.Cuts = promptings.Of(radiance.Kin(models, m.ID)).Cuts
			out[m.ID] = c
		}
	}
	return out, nil
}

// Generation is what Studio can send to a generation model, local or cloud, and whether id names
// one among models and the Cloud plugin's.
func Generation(ctx context.Context, db *store.Store, cloud *plugin.Cloud, models []radiance.Model, id string) (capability.Set, bool, error) {
	cards, err := Capabilities(ctx, db, models)
	if err != nil {
		return capability.Set{}, false, err
	}
	if c := cards[id]; c.Generates() {
		return c, true, nil
	}
	if cloud != nil && cloud.Generation != nil {
		if c, ok := cloud.Generation(id); ok {
			prompting, err := db.Models.Prompting(ctx, radiance.Kin(models, id))
			c.Cuts = prompting.Cuts
			return c, true, err
		}
	}
	return capability.Set{}, false, nil
}

// Name names a Radiance model whose card is in hand as radiance.NameOfModel names it from its
// ID: its Library record's name (saved, from Names), then its card's, then its ID read as words.
func Name(m radiance.Model, saved string) string {
	return cmp.Or(saved, m.Metadata.Name, radiance.ModelName(m.ID))
}

// Names are the names the Library's shared model records give Radiance models, by model ID.
func Names(ctx context.Context, db *store.Store) (map[string]string, error) {
	names := map[string]string{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id,name FROM library_items WHERE owner_id=0 AND kind=? AND name!=''", records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, name string
			if err := rows.Scan(&id, &name); err != nil {
				return err
			}
			names[id] = name
		}
		return rows.Err()
	})
	return names, err
}

type modelSummary struct {
	Model json.RawMessage `json:"model"`
	// Name is the record's name, else its card's, else its ID read as words.
	Name string `json:"name"`
	// Uncensored models are listed only to accounts with Uncensored Models access.
	Uncensored bool `json:"uncensored,omitempty"`
	// Named says its ID says it is uncensored, which no mark takes back.
	Named bool `json:"namedUncensored,omitempty"`
}

type modelList struct {
	Data []modelSummary `json:"data"`
}

// List is the models an account may use, each with its card and name.
func (s *Service) List(ctx context.Context, a accounts.Account, _ plugin.None) (modelList, error) {
	catalogue, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return modelList{}, plugin.UpstreamError(err)
	}
	records, err := s.records(ctx)
	if err != nil {
		return modelList{}, err
	}
	restricted, err := s.Store.Models.RestrictedModels(ctx)
	if err != nil {
		return modelList{}, err
	}
	out := []modelSummary{}
	for _, m := range catalogue {
		// A pool's members are its variants, listed once as the pool, as /api/models lists them.
		if m.Member {
			continue
		}
		out = append(out, modelSummary{Model: m.Card, Name: Name(m, records[m.ID].Name), Uncensored: restricted.Has(m.ID), Named: models.NamedUncensored(m.ID)})
	}
	return modelList{out}, nil
}

func (s *Service) records(ctx context.Context) (map[string]records.Entry, error) {
	out := map[string]records.Entry{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+records.SavedFields+" FROM library_items WHERE owner_id=0 AND kind=?", records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			entry, err := records.ScanSaved(rows)
			if err != nil {
				return err
			}
			out[entry.ID] = entry
		}
		return rows.Err()
	})
	return out, err
}

// Default is the default size and steps of a model Library defines, and its guidance, the
// larger of guidance_scale and true_cfg_scale; 0 where it sets none. Speed is the class it gives the
// model over its card's, empty to leave it.
type Default struct {
	Size     string
	Steps    int
	Guidance float64
	Speed    string
}

// Defaults reads the defaults of every model Library defines.
func Defaults(ctx context.Context, db *store.Store) (map[string]Default, error) {
	out := map[string]Default{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,coalesce(data->>'$.defaults.size',''),coalesce(data->>'$.defaults.num_inference_steps',0),
			max(coalesce(data->>'$.defaults.guidance_scale',0),coalesce(data->>'$.defaults.true_cfg_scale',0)),
			coalesce(data->>'$.speed','')
			FROM library_items WHERE owner_id=0 AND kind=?`, records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var d Default
			if err := rows.Scan(&id, &d.Size, &d.Steps, &d.Guidance, &d.Speed); err != nil {
				return err
			}
			out[id] = d
		}
		return rows.Err()
	})
	return out, err
}
