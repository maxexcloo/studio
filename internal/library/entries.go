package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const modelKind = "models"
const presetKind = "presets"
const peopleKind = "people"

const notFound = "Library record not found"

var errConflict error = plugin.ConflictError("This Library record changed since it was loaded")
var errInvalid error = plugin.InputError("Provide a name and valid Library data")

type Entry struct {
	Owner       int64           `json:"-"`
	Kind        string          `json:"kind"`
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Data        json.RawMessage `json:"data"`
	Uncensored  bool            `json:"uncensored"`
	Version     int64           `json:"version"`
	// Installed says whether a LoRA's file is in Radiance's lora-dir, where Studio can tell.
	Installed *bool `json:"installed,omitempty"`
	// Source is what Civitai says of a LoRA's file, from the metadata file beside it in Radiance.
	Source *Source `json:"source,omitempty"`
	// Latest is the newest Civitai version of a LoRA's model, and Outdated says the record's is older.
	Latest   *LatestVersion `json:"latest,omitempty"`
	Outdated bool           `json:"outdated,omitempty"`
	// SavedAt is when this version was saved, in Unix milliseconds, where a read includes it.
	SavedAt int64 `json:"savedAt,omitempty"`
}

const fields = "owner_id,kind,id,name,description,data,uncensored,version"

// saved adds when a library_items row's current version was saved, for scanSaved.
const saved = fields + `,(SELECT saved_at FROM library_item_versions v WHERE v.owner_id=library_items.owner_id
	AND v.kind=library_items.kind AND v.id=library_items.id AND v.version=library_items.version)`

const createItem = `INSERT INTO library_items VALUES (?1,?2,?3,?4,?5,?6,?7,
	coalesce((SELECT max(version)+1 FROM library_item_versions WHERE owner_id=?1 AND kind=?2 AND id=?3),1))`

func scope(kind string, account store.Account) (int64, bool) {
	switch kind {
	case modelKind, "packs", "phrases", "styles", "guides", "guide-bindings", "shared-presets":
		return 0, true
	case "loras":
		return 0, account.Access.Features["loras"]
	case "profiles":
		return 0, account.Role == store.Administrator
	case presetKind:
		return account.ID, true
	case peopleKind:
		return account.ID, account.Access.Features["characters"]
	default:
		return 0, false
	}
}

func scan(row interface{ Scan(...any) error }) (Entry, error) {
	var e Entry
	var raw string
	err := row.Scan(&e.Owner, &e.Kind, &e.ID, &e.Name, &e.Description, &raw, &e.Uncensored, &e.Version)
	e.Data = json.RawMessage(raw)
	return e, err
}

// scanSaved reads a record followed by its saved time.
func scanSaved(row interface{ Scan(...any) error }) (Entry, error) {
	var e Entry
	var raw string
	err := row.Scan(&e.Owner, &e.Kind, &e.ID, &e.Name, &e.Description, &raw, &e.Uncensored, &e.Version, &e.SavedAt)
	e.Data = json.RawMessage(raw)
	return e, err
}

func entries(ctx context.Context, db *store.Store, owner int64, kind, query, after string, account store.Account, limit int) ([]Entry, error) {
	allowed, err := json.Marshal(account.Access.Models)
	if err != nil {
		return nil, err
	}
	uncensored := account.Access.Features["uncensoredModels"]
	items := []Entry{}
	err = db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+saved+` FROM library_items WHERE owner_id=? AND kind=? AND id>?
			AND (uncensored=0 OR ?) AND (?='' OR instr(lower(name || ' ' || description || ' ' || data),lower(?))>0)
			AND (kind<>'models' OR ((? OR id IN (SELECT value FROM json_each(?))) AND
				(? OR NOT EXISTS(SELECT 1 FROM restricted_models WHERE model=library_items.id))))
			ORDER BY id LIMIT ?`, owner, kind, after, uncensored, query, query, account.Access.AllModels, string(allowed), uncensored, limit)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (Entry, error) { return scanSaved(rows) })
		return err
	})
	return items, err
}

func get(ctx context.Context, db *store.Store, owner int64, kind, id string) (Entry, error) {
	var e Entry
	err := db.Read(ctx, func(tx *sql.Tx) error {
		var err error
		e, err = scanSaved(tx.QueryRowContext(ctx, "SELECT "+saved+" FROM library_items WHERE owner_id=? AND kind=? AND id=?", owner, kind, id))
		return err
	})
	return e, err
}

// save writes a record's next version, saved by account `by`, or by Studio itself when it is 0.
func save(ctx context.Context, tx *sql.Tx, e Entry, by int64) (Entry, error) {
	var result Entry
	var err error
	if e.Version == 0 {
		result, err = scan(tx.QueryRowContext(ctx, createItem+` ON CONFLICT(owner_id,kind,id) DO NOTHING RETURNING `+fields,
			e.Owner, e.Kind, e.ID, e.Name, e.Description, string(e.Data), e.Uncensored))
	} else {
		result, err = scan(tx.QueryRowContext(ctx, `UPDATE library_items SET name=?,description=?,data=?,uncensored=?,version=version+1
			WHERE owner_id=? AND kind=? AND id=? AND version=? RETURNING `+fields,
			e.Name, e.Description, string(e.Data), e.Uncensored, e.Owner, e.Kind, e.ID, e.Version))
	}
	if errors.Is(err, sql.ErrNoRows) {
		return result, errConflict
	}
	if err != nil {
		return result, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE library_item_versions SET saved_by=NULLIF(?,0)
		WHERE owner_id=? AND kind=? AND id=? AND version=?`, by, result.Owner, result.Kind, result.ID, result.Version); err != nil {
		return result, err
	}
	return result, describeModel(ctx, tx, result)
}

// describeModel tells Studio's core what a model entry says of its model: that it is restricted,
// and its family.
func describeModel(ctx context.Context, tx *sql.Tx, e Entry) error {
	if e.Kind != modelKind {
		return nil
	}
	if e.Uncensored {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO restricted_models VALUES (?)", e.ID); err != nil {
			return err
		}
	}
	var settings modelData
	if err := json.Unmarshal(e.Data, &settings); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO model_capabilities(model,family) VALUES (?,NULLIF(?,''))
		ON CONFLICT(model) DO UPDATE SET family=excluded.family`, e.ID, settings.Family)
	return err
}

func validate(ctx context.Context, db *store.Store, e *Entry) error {
	e.Name = strings.TrimSpace(e.Name)
	var object map[string]json.RawMessage
	if e.ID == "" || len(e.ID) > 256 || e.Version < 0 || e.Name == "" || len(e.Name) > 160 ||
		len(e.Description) > 16<<10 || json.Unmarshal(e.Data, &object) != nil || object == nil {
		return errInvalid
	}
	switch e.Kind {
	case presetKind, "shared-presets":
		// A LoRA stack preset (parts ["loras"]) names a model family instead of a model.
		var preset struct {
			Model  string            `json:"model"`
			Family string            `json:"family"`
			Parts  []string          `json:"parts"`
			LoRAs  []json.RawMessage `json:"loras"`
		}
		if json.Unmarshal(e.Data, &preset) != nil {
			return errInvalid
		}
		stack := len(preset.Parts) == 1 && preset.Parts[0] == "loras"
		if stack && (len(preset.LoRAs) == 0 || strings.TrimSpace(preset.Family) == "" && strings.TrimSpace(preset.Model) == "") ||
			!stack && strings.TrimSpace(preset.Model) == "" {
			return errInvalid
		}
	case modelKind:
		var settings modelData
		if json.Unmarshal(e.Data, &settings) != nil || (settings.Kind != "image" && settings.Kind != "video" && settings.Kind != "chat") {
			return errInvalid
		}
		for key := range settings.Defaults {
			switch key {
			case "size", "num_inference_steps", "negative_prompt", "seed", "n", "seconds", "guidance_scale", "true_cfg_scale", "sampler", "scheduler", "output_format", "quality", "background":
			default:
				return errInvalid
			}
		}
	case "styles":
		var style struct {
			Group StyleGroup `json:"group"`
		}
		if json.Unmarshal(e.Data, &style) != nil || !style.Group.valid() {
			return errInvalid
		}
	case "phrases":
		var phrase struct{ Section, Phrase string }
		if json.Unmarshal(e.Data, &phrase) != nil || strings.TrimSpace(phrase.Section) == "" || strings.TrimSpace(phrase.Phrase) == "" {
			return errInvalid
		}
	case "packs":
		var pack struct{ Phrases map[string]string }
		if json.Unmarshal(e.Data, &pack) != nil || len(pack.Phrases) == 0 {
			return errInvalid
		}
	case "guide-bindings":
		var binding struct {
			Guide string `json:"guide"`
			Model string `json:"model"`
			Task  string `json:"task"`
		}
		if json.Unmarshal(e.Data, &binding) != nil || binding.Guide == "" || binding.Model == "" ||
			(binding.Task != "" && len(binding.Task) > 80) {
			return errInvalid
		}
		g, err := get(ctx, db, 0, "guides", binding.Guide)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && g.Uncensored && !e.Uncensored) {
			return errInvalid
		}
		if err != nil {
			return err
		}
	case peopleKind:
		var refs struct{ ReferenceIDs []int64 }
		if json.Unmarshal(e.Data, &refs) != nil || len(refs.ReferenceIDs) > 12 {
			return errInvalid
		}
		for _, id := range refs.ReferenceIDs {
			m, err := db.Media(ctx, e.Owner, id)
			if errors.Is(err, sql.ErrNoRows) || (err == nil && (m.DeletedAt != nil || m.Kind != "image")) {
				return errInvalid
			}
			if err != nil {
				return err
			}
		}
	}
	return nil
}

// ModelGuidance is each Library model record's default guidance, the larger of guidance_scale and
// true_cfg_scale, by model ID; a model without either is absent.
func ModelGuidance(ctx context.Context, db *store.Store) (map[string]float64, error) {
	guidance := map[string]float64{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id,data FROM library_items WHERE owner_id=0 AND kind=?", modelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var raw []byte
			if err := rows.Scan(&id, &raw); err != nil {
				return err
			}
			var data struct {
				Defaults struct {
					Guidance float64 `json:"guidance_scale"`
					TrueCFG  float64 `json:"true_cfg_scale"`
				} `json:"defaults"`
			}
			if json.Unmarshal(raw, &data) == nil && max(data.Defaults.Guidance, data.Defaults.TrueCFG) > 0 {
				guidance[id] = max(data.Defaults.Guidance, data.Defaults.TrueCFG)
			}
		}
		return rows.Err()
	})
	return guidance, err
}
