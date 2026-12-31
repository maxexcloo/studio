// Package records is a Library record as it is stored: a model, LoRA, template or guide, its versions and its
// review. It reads and writes them and knows nothing of who asked, of what else a change leads to or of what
// a kind's data means, which are for the parts above it.
package records

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
)

// ModelKind is the kind of a model's record. The others are loras, styles (templates) and guides.
const ModelKind = "models"

// A record's ID, name and description, and a download link, are bounded in bytes.
const (
	MaxEntryID          = 256
	MaxEntryName        = 160
	MaxEntryDescription = 16 << 10
	MaxLink             = 2048
)

// NotFound is what a person is told of a record that isn't there or that they may not see.
const NotFound = "Library record not found"

// ErrConflict refuses a change to a version that is no longer the current one, and ErrInvalid a record
// whose name or data can't be saved.
var ErrConflict error = plugin.ConflictError("This Library record changed since it was loaded")

var ErrInvalid error = plugin.InputError("Provide a name and valid Library data")

// Entry is a record.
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

// Review is who marked a record reviewed, and when.
type Review struct {
	By string `json:"by"`
	At int64  `json:"at"`
	// Changed says a version was saved since without review: a new file, or a change Chat, MCP or
	// Studio itself made. It stays reviewed, so nothing using it disappears.
	Changed bool `json:"changed,omitempty"`
}

// fields are the columns scan reads.
const fields = "owner_id,kind,id,name,description,data,uncensored,version"

// savedFields adds when a library_items row's current version was saved, and who reviewed it when, for scanSaved.
const savedFields = fields + `,(SELECT saved_at FROM library_item_versions v WHERE v.owner_id=library_items.owner_id
	AND v.kind=library_items.kind AND v.id=library_items.id AND v.version=library_items.version),
	reviewed_at,coalesce((SELECT name FROM accounts WHERE id=library_items.reviewed_by),''),version>coalesce(reviewed_version,version)`

const createItem = `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (?1,?2,?3,?4,?5,?6,?7,
	coalesce((SELECT max(version)+1 FROM library_item_versions WHERE owner_id=?1 AND kind=?2 AND id=?3),1))`

// nextVersion numbers a saved record after the highest version it or its history holds. A renamed record can
// be behind its history, which keeps what an earlier record of that name saved.
const nextVersion = `1+max(library_items.version,coalesce((SELECT max(v.version) FROM library_item_versions v
	WHERE v.owner_id=library_items.owner_id AND v.kind=library_items.kind AND v.id=library_items.id),0))`

// byName turns Uncensored on for a model whose ID says it is.
func (e *Entry) byName() {
	e.Named = e.Kind == ModelKind && models.NamedUncensored(e.ID)
	e.Uncensored = e.Uncensored || e.Named
}

// scan reads a record alone.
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

// Entries are up to limit of a collection's records after an ID that match a query, as an account may see them.
func Entries(ctx context.Context, db *store.Store, owner int64, kind, query, after string, account accounts.Account, limit int) ([]Entry, error) {
	var items []Entry
	err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		items, err = EntriesIn(ctx, tx, owner, kind, query, after, account, limit)
		return err
	})
	return items, err
}

// EntriesIn is Entries within a read that goes on to read more as of the same moment.
func EntriesIn(ctx context.Context, tx *sql.Tx, owner int64, kind, query, after string, account accounts.Account, limit int) ([]Entry, error) {
	allowed, err := json.Marshal(account.Access.Models)
	if err != nil {
		return nil, err
	}
	uncensored := account.Access.Features["uncensoredModels"]
	rows, err := tx.QueryContext(ctx, "SELECT "+savedFields+` FROM library_items WHERE owner_id=? AND kind=? AND id>?
		AND (uncensored=0 OR ?) AND (?='' OR instr(lower(name || ' ' || description || ' ' || data),lower(?))>0)
		AND (kind<>'models' OR ((? OR id IN (SELECT value FROM json_each(?))) AND
			(? OR NOT named_uncensored(id) AND NOT EXISTS(SELECT 1 FROM restricted_models WHERE model=library_items.id))))
		ORDER BY id LIMIT ?`, owner, kind, after, uncensored, query, query, account.Access.AllModels, string(allowed), uncensored, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Entry, error) {
		e, err := scanSaved(rows)
		HideVersion(account, &e)
		return e, err
	})
}

// Get is a record with its saved time and review, or sql.ErrNoRows.
func Get(ctx context.Context, db *store.Store, owner int64, kind, id string) (Entry, error) {
	var e Entry
	err := db.Read(ctx, func(tx *sql.Tx) error {
		var err error
		e, err = scanSaved(tx.QueryRowContext(ctx, "SELECT "+savedFields+" FROM library_items WHERE owner_id=? AND kind=? AND id=?", owner, kind, id))
		return err
	})
	return e, err
}

// Shared is a record everyone shares, read inside a write, or sql.ErrNoRows.
func Shared(ctx context.Context, tx *sql.Tx, kind, id string) (Entry, error) {
	return scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM library_items WHERE owner_id=0 AND kind=? AND id=?", kind, id))
}

// SharedAt is Shared for an account that last read the record at a version, sql.ErrNoRows where it has moved
// on or the account may not see it.
func SharedAt(ctx context.Context, tx *sql.Tx, a accounts.Account, kind, id string, version int64) (Entry, error) {
	return scan(tx.QueryRowContext(ctx, "SELECT "+fields+` FROM library_items WHERE owner_id=0
		AND kind=? AND id=? AND version=? AND (? OR uncensored=0)`,
		kind, id, version, a.Access.Features["uncensoredModels"]))
}

// AllShared are all of a kind's records that everyone shares, by ID, whoever may see them.
func AllShared(ctx context.Context, db *store.Store, kind string) (map[string]Entry, error) {
	out := map[string]Entry{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+savedFields+" FROM library_items WHERE owner_id=0 AND kind=?", kind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			entry, err := scanSaved(rows)
			if err != nil {
				return err
			}
			out[entry.ID] = entry
		}
		return rows.Err()
	})
	return out, err
}

// Save writes a record's next version, saved by account `by`, or by Studio itself when it is 0. A
// new record starts Not Reviewed unless e.Review marks it, or Changed where e.Reviewed says so; a saved
// one keeps its review.
func Save(ctx context.Context, tx *sql.Tx, e Entry, by int64) (Entry, error) {
	var result Entry
	var err error
	if e.Version == 0 {
		result, err = scan(tx.QueryRowContext(ctx, createItem+` ON CONFLICT(owner_id,kind,id) DO NOTHING RETURNING `+fields,
			e.Owner, e.Kind, e.ID, e.Name, e.Description, string(e.Data), e.Uncensored))
	} else {
		result, err = scan(tx.QueryRowContext(ctx, `UPDATE library_items SET name=?,description=?,data=?,uncensored=?,version=`+nextVersion+`
			WHERE owner_id=? AND kind=? AND id=? AND version=? RETURNING `+fields,
			e.Name, e.Description, string(e.Data), e.Uncensored, e.Owner, e.Kind, e.ID, e.Version))
	}
	if errors.Is(err, sql.ErrNoRows) {
		return result, ErrConflict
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
		if err := MarkReviewed(ctx, tx, result, by); err != nil {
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
	return Reread(ctx, tx, result)
}

// Reread reads a record again inside a write, with its saved time and review.
func Reread(ctx context.Context, tx *sql.Tx, e Entry) (Entry, error) {
	return scanSaved(tx.QueryRowContext(ctx, "SELECT "+savedFields+" FROM library_items WHERE owner_id=? AND kind=? AND id=?", e.Owner, e.Kind, e.ID))
}

// MarkReviewed marks a record reviewed now by account `by`, or by Studio itself when it is 0.
func MarkReviewed(ctx context.Context, tx *sql.Tx, e Entry, by int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE library_items SET reviewed_at=CAST(unixepoch('subsec') * 1000 AS INTEGER),
		reviewed_by=NULLIF(?,0),reviewed_version=version WHERE owner_id=? AND kind=? AND id=?`, by, e.Owner, e.Kind, e.ID)
	return err
}

// describeModel tells Studio's core whether a model entry's model is restricted.
func describeModel(ctx context.Context, tx *sql.Tx, e Entry) error {
	if e.Kind != ModelKind {
		return nil
	}
	query := "DELETE FROM restricted_models WHERE model=?"
	if e.Uncensored {
		query = "INSERT OR IGNORE INTO restricted_models VALUES (?)"
	}
	_, err := tx.ExecContext(ctx, query, e.ID)
	return err
}

// Unreviewed lists up to 50 of a collection's records no one has reviewed yet.
func Unreviewed(ctx context.Context, db *store.Store, owner int64, kind string, a accounts.Account) ([]Entry, error) {
	found := []Entry{}
	for after := ""; ; {
		page, err := Entries(ctx, db, owner, kind, "", after, a, 256)
		if err != nil || len(page) == 0 {
			return found, err
		}
		for _, e := range page {
			if e.Reviewed == nil {
				if found = append(found, e); len(found) == 50 {
					return found, nil
				}
			}
		}
		after = page[len(page)-1].ID
	}
}

// AllVisible are all of a collection's records an account may see.
func AllVisible(ctx context.Context, db *store.Store, owner int64, kind string, a accounts.Account) ([]Entry, error) {
	result := []Entry{}
	after := ""
	for {
		rows, err := Entries(ctx, db, owner, kind, "", after, a, 256)
		if err != nil {
			return nil, err
		}
		result = append(result, rows...)
		if len(rows) < 256 {
			return result, nil
		}
		after = rows[len(rows)-1].ID
	}
}
