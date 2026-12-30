package library

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
)

const modelKind = "models"

// A record's ID, name and description, and a download link, are bounded in bytes.
const (
	MaxEntryID          = 256
	MaxEntryName        = 160
	MaxEntryDescription = 16 << 10
	MaxLink             = 2048
)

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
	// Named says a model's ID says it is uncensored, so Uncensored is on whatever the record holds.
	Named bool `json:"namedUncensored,omitempty"`
	// Installed says whether a LoRA's file is in Radiance's lora-dir, where Studio can tell.
	Installed *bool `json:"installed,omitempty"`
	// Source is what Civitai says of a LoRA's file, from the metadata file beside it in Radiance.
	Source *Source `json:"source,omitempty"`
	// Latest is the newest Civitai version of a LoRA's model, and Outdated says the record's is older.
	Latest   *LatestVersion `json:"latest,omitempty"`
	Outdated bool           `json:"outdated,omitempty"`
	// Unloadable says Radiance has refused a LoRA on every model it was asked about.
	Unloadable bool `json:"unloadable,omitempty"`
	// Customised is set on a built-in template's record: whether it differs from the built-in.
	Customised *bool `json:"customised,omitempty"`
	// SavedAt is when this version was saved, in Unix milliseconds, where a read includes it.
	SavedAt int64 `json:"savedAt,omitempty"`
	// Reviewed is who marked the record reviewed and when; nil until an administrator does. Sent with a
	// new record, as an import or Undo Delete does, only its Changed is kept.
	Reviewed *Review `json:"reviewed,omitempty"`
	// Review, sent with a save, marks the record reviewed by whoever saves it.
	Review bool `json:"review,omitempty"`
}

type Review struct {
	By string `json:"by"`
	At int64  `json:"at"`
	// Changed says a version was saved since without review: a new file, or a change Chat, MCP or
	// Studio itself made. It stays reviewed, so nothing using it disappears.
	Changed bool `json:"changed,omitempty"`
}

const fields = "owner_id,kind,id,name,description,data,uncensored,version"

// saved adds when a library_items row's current version was saved, and who reviewed it when, for scanSaved.
const saved = fields + `,(SELECT saved_at FROM library_item_versions v WHERE v.owner_id=library_items.owner_id
	AND v.kind=library_items.kind AND v.id=library_items.id AND v.version=library_items.version),
	reviewed_at,coalesce((SELECT name FROM accounts WHERE id=library_items.reviewed_by),''),version>coalesce(reviewed_version,version)`

const createItem = `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (?1,?2,?3,?4,?5,?6,?7,
	coalesce((SELECT max(version)+1 FROM library_item_versions WHERE owner_id=?1 AND kind=?2 AND id=?3),1))`

func (l library) scope(kind string, account accounts.Account) (int64, bool) {
	switch kind {
	case modelKind, "styles", "guides":
		return 0, true
	case "loras":
		return 0, account.Access.Features["loras"]
	default:
		return 0, false
	}
}

// byName turns Uncensored on for a model whose ID says it is.
func (e *Entry) byName() {
	e.Named = e.Kind == modelKind && models.NamedUncensored(e.ID)
	e.Uncensored = e.Uncensored || e.Named
}

func scan(row interface{ Scan(...any) error }) (Entry, error) {
	var e Entry
	var raw string
	err := row.Scan(&e.Owner, &e.Kind, &e.ID, &e.Name, &e.Description, &raw, &e.Uncensored, &e.Version)
	e.Data = json.RawMessage(raw)
	e.byName()
	return e, err
}

// scanSaved reads a record followed by its saved time and review.
func scanSaved(row interface{ Scan(...any) error }) (Entry, error) {
	var e Entry
	var raw, by string
	var at sql.NullInt64
	var changed bool
	err := row.Scan(&e.Owner, &e.Kind, &e.ID, &e.Name, &e.Description, &raw, &e.Uncensored, &e.Version, &e.SavedAt, &at, &by, &changed)
	e.Data = json.RawMessage(raw)
	e.byName()
	if at.Valid {
		e.Reviewed = &Review{By: by, At: at.Int64, Changed: changed}
	}
	return e, err
}

func entries(ctx context.Context, db *store.Store, owner int64, kind, query, after string, account accounts.Account, limit int) ([]Entry, error) {
	var items []Entry
	err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		items, err = entriesIn(ctx, tx, owner, kind, query, after, account, limit)
		return err
	})
	return items, err
}

// entriesIn is entries within a read that goes on to read more as of the same moment.
func entriesIn(ctx context.Context, tx *sql.Tx, owner int64, kind, query, after string, account accounts.Account, limit int) ([]Entry, error) {
	allowed, err := json.Marshal(account.Access.Models)
	if err != nil {
		return nil, err
	}
	uncensored := account.Access.Features["uncensoredModels"]
	rows, err := tx.QueryContext(ctx, "SELECT "+saved+` FROM library_items WHERE owner_id=? AND kind=? AND id>?
		AND (uncensored=0 OR ?) AND (?='' OR instr(lower(name || ' ' || description || ' ' || data),lower(?))>0)
		AND (kind<>'models' OR ((? OR id IN (SELECT value FROM json_each(?))) AND
			(? OR NOT named_uncensored(id) AND NOT EXISTS(SELECT 1 FROM restricted_models WHERE model=library_items.id))))
		ORDER BY id LIMIT ?`, owner, kind, after, uncensored, query, query, account.Access.AllModels, string(allowed), uncensored, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Entry, error) {
		e, err := scanSaved(rows)
		hideVersion(account, &e)
		return e, err
	})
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

// save writes a record's next version, saved by account `by`, or by Studio itself when it is 0. A
// new record starts Not Reviewed unless e.Review marks it, or Changed where e.Reviewed says so; a saved
// one keeps its review.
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
	changed := e.Version == 0 && e.Reviewed != nil && e.Reviewed.Changed
	if e.Review || changed {
		if err := review(ctx, tx, result, by); err != nil {
			return result, err
		}
	}
	if changed && !e.Review {
		if _, err := tx.ExecContext(ctx, "UPDATE library_items SET reviewed_version=0 WHERE owner_id=? AND kind=? AND id=?",
			result.Owner, result.Kind, result.ID); err != nil {
			return result, err
		}
	}
	if err := describeModel(ctx, tx, result); err != nil {
		return result, err
	}
	return reread(ctx, tx, result)
}

// reread reads a record again inside a write, with its saved time and review.
func reread(ctx context.Context, tx *sql.Tx, e Entry) (Entry, error) {
	return scanSaved(tx.QueryRowContext(ctx, "SELECT "+saved+" FROM library_items WHERE owner_id=? AND kind=? AND id=?", e.Owner, e.Kind, e.ID))
}

// review marks a record reviewed now by account `by`, or by Studio itself when it is 0.
func review(ctx context.Context, tx *sql.Tx, e Entry, by int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE library_items SET reviewed_at=CAST(unixepoch('subsec') * 1000 AS INTEGER),
		reviewed_by=NULLIF(?,0),reviewed_version=version WHERE owner_id=? AND kind=? AND id=?`, by, e.Owner, e.Kind, e.ID)
	return err
}

// describeModel tells Studio's core whether a model entry's model is restricted.
func describeModel(ctx context.Context, tx *sql.Tx, e Entry) error {
	if e.Kind != modelKind {
		return nil
	}
	query := "DELETE FROM restricted_models WHERE model=?"
	if e.Uncensored {
		query = "INSERT OR IGNORE INTO restricted_models VALUES (?)"
	}
	_, err := tx.ExecContext(ctx, query, e.ID)
	return err
}

func validate(e *Entry) error {
	e.Name = strings.TrimSpace(e.Name)
	var object map[string]json.RawMessage
	if e.ID == "" || len(e.ID) > MaxEntryID || e.Version < 0 || e.Name == "" || len(e.Name) > MaxEntryName ||
		len(e.Description) > MaxEntryDescription || json.Unmarshal(e.Data, &object) != nil || object == nil {
		return errInvalid
	}
	switch e.Kind {
	case modelKind:
		var settings modelData
		if json.Unmarshal(e.Data, &settings) != nil || !validModelKind(settings.Kind) ||
			settings.Speed != "" && !slices.Contains(capability.Speeds, settings.Speed) ||
			len(settings.UncensoredVersion) > MaxEntryID || strings.TrimSpace(settings.UncensoredVersion) != settings.UncensoredVersion || settings.UncensoredVersion == e.ID && e.ID != "" {
			return errInvalid
		}
		if err := validCloud(object["cloud"]); err != nil {
			return err
		}
		for key := range settings.Defaults {
			if !validModelDefault(settings.Kind, key) {
				return errInvalid
			}
		}
	case "styles":
		var style struct {
			Kind              string
			Modifier, Dynamic bool
			Group             TemplateGroup
			Pick, Open, Fresh bool
			Needs             Need
			Opposes, Aspect   string
			Speech            Speech
		}
		if json.Unmarshal(e.Data, &style) != nil {
			return errInvalid
		}
		groups, grouped := folders[style.Kind]
		switch {
		case style.Group != "" && !slices.Contains(groups, style.Group), grouped && style.Group == "" && !style.Modifier && !e.Uncensored && !style.Open:
			return errFolder
		case style.Needs != "" && !slices.Contains(style.Needs.Choices(), style.Needs):
			return plugin.InputError("Needs is cuts or sound")
		case style.Speech != "" && !slices.Contains(style.Speech.Choices(), style.Speech):
			return plugin.InputError("Speech is open, talk, silent or asked")
		case len(style.Opposes) > MaxEntryID || style.Opposes != "" && style.Opposes == e.ID:
			return plugin.InputError("A modifier opposes another modifier, by its ID")
		case style.Pick && (style.Group == "" || style.Modifier):
			return plugin.InputError("Only a template in a folder can pick from it")
		}
		if _, ok := capability.Ratio(style.Aspect); style.Aspect != "" && !ok {
			return plugin.InputError("Give the shape as width:height, such as 9:16")
		}
	case "guides":
		var says models.GuidePrompting
		if json.Unmarshal(e.Data, &says) != nil {
			return errInvalid
		}
		if !says.Format.Known() {
			return plugin.InputError("A guide's prompt format is prose or sections")
		}
	}
	return nil
}

// validCloud checks what a cloud model's record says the model takes, over what Studio knows of it.
func validCloud(says json.RawMessage) error {
	if says == nil {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(says))
	decoder.DisallowUnknownFields()
	var takes radiance.CloudTakes
	if err := decoder.Decode(&takes); err != nil {
		return plugin.InputError("A model's cloud settings are edit, references, startFrame, endFrame, audio, length, aspects, qualities, resolutions and endResolutions")
	}
	badShape := slices.ContainsFunc(takes.Aspects, func(a string) bool { _, ok := capability.Ratio(a); return !ok })
	l := takes.Length
	if badShape || takes.References < 0 || takes.References > 16 || l != nil && (l.MinFrames < 1 || l.MaxFrames < l.MinFrames || l.FrameStep < 1 || l.FPS <= 0) {
		return plugin.InputError("Check the cloud settings: shapes are width:height, at most 16 references, and a length runs from its fewest frames to its most")
	}
	return nil
}

func validModelKind(kind string) bool {
	return kind == "image" || kind == "video" || kind == "audio" || kind == "chat"
}

func validModelDefault(kind, key string) bool {
	switch kind {
	case "image":
		switch key {
		case "size", "num_inference_steps", "negative_prompt", "seed", "guidance_scale", "true_cfg_scale", "sampler", "scheduler", "output_format", "quality", "background", "rebalance":
			return true
		}
	case "video":
		switch key {
		case "size", "num_inference_steps", "negative_prompt", "seed", "seconds", "guidance_scale", "true_cfg_scale", "sampler", "scheduler", "quality", "rebalance", "latent_upscale", "upscale_refine_steps":
			return true
		}
	case "audio":
		switch key {
		case "seconds", "voice", "instructions", "seed":
			return true
		}
	}
	return false
}
