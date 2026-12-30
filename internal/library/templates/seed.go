package templates

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func builtInEntry(s Template) records.Entry {
	data, _ := json.Marshal(struct {
		Kind        string        `json:"kind"`
		Instruction string        `json:"instruction"`
		Video       string        `json:"video,omitempty"`
		Modifier    bool          `json:"modifier,omitempty"`
		Dynamic     bool          `json:"dynamic,omitempty"`
		Actions     []string      `json:"actions,omitempty"`
		Group       TemplateGroup `json:"group,omitempty"`
		Pick        bool          `json:"pick,omitempty"`
		Needs       Need          `json:"needs,omitempty"`
		Opposes     string        `json:"opposes,omitempty"`
		Aspect      string        `json:"aspect,omitempty"`
		Speech      Speech        `json:"speech,omitempty"`
		Open        bool          `json:"open,omitempty"`
		Fresh       bool          `json:"fresh,omitempty"`
	}{s.Kind, s.Instruction, s.Video, s.Modifier, s.Dynamic, s.Actions, s.Group, s.Pick, s.Needs, s.Opposes, s.Aspect, s.Speech, s.Open, s.Fresh})
	return records.Entry{Kind: "styles", ID: s.ID, Name: s.Name, Description: s.Description, Data: data}
}

// builtIn is a built-in template as its Library record, enabled.
func builtIn(id string) (records.Entry, bool) {
	for _, s := range systemTemplates {
		if s.ID == id {
			return builtInEntry(s), true
		}
	}
	return records.Entry{}, false
}

// sameWording reports whether a record says what the built-in says, whether or not it is enabled.
func sameWording(record, original records.Entry) bool {
	var a, b map[string]any
	if json.Unmarshal(record.Data, &a) != nil || json.Unmarshal(original.Data, &b) != nil {
		return false
	}
	delete(a, "enabled")
	return record.Name == original.Name && record.Description == original.Description && !record.Uncensored && reflect.DeepEqual(a, b)
}

// withWording is the built-in's wording on a record, keeping whether it is enabled.
func withWording(record, original records.Entry) records.Entry {
	var enabled struct{ Enabled *bool }
	if json.Unmarshal(record.Data, &enabled) == nil && enabled.Enabled != nil && !*enabled.Enabled {
		var data map[string]any
		_ = json.Unmarshal(original.Data, &data)
		data["enabled"] = false
		original.Data, _ = json.Marshal(data)
	}
	original.Version = record.Version
	return original
}

// Seed keeps a Library record of each built-in template: it adds one the first time Studio
// knows it, moves one still worded as it was seeded to the current wording, and removes any retired
// built-in that nobody edited. A record someone edited keeps its words and gains only what the
// built-in newly says it is made for (gain), and one someone deleted stays deleted.
func Seed(ctx context.Context, db *store.Store) error {
	return db.Write(ctx, func(tx *sql.Tx) error {
		// Retire built-ins removed from systemTemplates when their Library record is still unedited;
		// user-edited records stay as custom templates.
		rows, err := tx.QueryContext(ctx, "SELECT id, entry FROM library_style_seeds")
		if err != nil {
			return err
		}
		type seeded struct {
			id  string
			raw []byte
		}
		existing := make(map[string][]byte, len(systemTemplates))
		currentByID := make(map[string]Template, len(systemTemplates))
		for _, s := range systemTemplates {
			currentByID[s.ID] = s
		}
		var retired []seeded
		for rows.Next() {
			var s seeded
			if err := rows.Scan(&s.id, &s.raw); err != nil {
				rows.Close()
				return err
			}
			existing[s.id] = s.raw
			if _, ok := currentByID[s.id]; !ok {
				retired = append(retired, s)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for _, s := range retired {
			var before records.Entry
			if err := json.Unmarshal(s.raw, &before); err != nil {
				return err
			}
			record, err := records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+" FROM library_items WHERE owner_id=0 AND kind='styles' AND id=?", s.id))
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil && sameWording(record, before) {
				if _, err := tx.ExecContext(ctx, "DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id=?", s.id); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id=?", s.id); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM library_style_seeds WHERE id=?", s.id); err != nil {
				return err
			}
		}

		for _, style := range systemTemplates {
			current := builtInEntry(style)
			current.Review = true
			wording, _ := json.Marshal(current)
			raw, found := existing[style.ID]
			if found {
				if bytes.Equal(raw, wording) {
					continue
				}
				var before records.Entry
				if err := json.Unmarshal(raw, &before); err != nil {
					return err
				}
				if sameWording(current, before) {
					continue
				}
				record, err := records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+" FROM library_items WHERE owner_id=0 AND kind='styles' AND id=?", style.ID))
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return err
				}
				if err == nil {
					if sameWording(record, before) {
						if _, err := records.Save(ctx, tx, withWording(record, current), 0); err != nil {
							return err
						}
					} else if err := gain(ctx, tx, record, before, current); err != nil {
						return err
					}
				}
			} else if _, err := records.Save(ctx, tx, current, 0); err != nil && !errors.Is(err, records.ErrConflict) {
				// A record already under a built-in's ID is someone's own and stays.
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO library_style_seeds VALUES (?,?)
				ON CONFLICT(id) DO UPDATE SET entry=excluded.entry`, style.ID, string(wording)); err != nil {
				return err
			}
		}
		return nil
	})
}

// madeFor are the keys of a template's record that say what it is made for, beside its words.
var madeFor = []string{"pick", "needs", "opposes", "aspect", "speech", "open", "fresh"}

// gain gives a built-in's edited record what the built-in newly says it is made for: each key neither
// its seed nor the record has. As the seed then has it, one someone takes out later stays out. The
// record keeps its review.
func gain(ctx context.Context, tx *sql.Tx, record, before, current records.Entry) error {
	var held, seeded, says map[string]json.RawMessage
	for _, read := range []struct {
		from records.Entry
		to   *map[string]json.RawMessage
	}{{record, &held}, {before, &seeded}, {current, &says}} {
		if err := json.Unmarshal(read.from.Data, read.to); err != nil {
			return err
		}
	}
	gained := false
	for _, key := range madeFor {
		if says[key] != nil && seeded[key] == nil && held[key] == nil {
			held[key], gained = says[key], true
		}
	}
	if !gained {
		return nil
	}
	record.Data, _ = json.Marshal(held)
	saved, err := records.Save(ctx, tx, record, 0)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE library_items SET reviewed_version=version WHERE owner_id=0 AND kind='styles' AND id=? AND reviewed_version=?`, saved.ID, saved.Version-1)
	return err
}

// MarkCustomised says, on each built-in template's record, whether it differs from the built-in.
func MarkCustomised(items []records.Entry) {
	for n, e := range items {
		if original, ok := builtIn(e.ID); ok {
			items[n].Customised = new(!sameWording(e, original))
		}
	}
}

// RestoreForm names a built-in template and the version of its record last read.
type RestoreForm struct {
	ID      string `json:"-" path:"id"`
	Version int64  `json:"version"`
	// Review marks what is restored reviewed by whoever restores it.
	Review bool `json:"review,omitempty"`
}

// Restore saves a built-in template's wording as its record's next version, or recreates a
// deleted one at version 0; whether it is enabled stays.
func (s *Service) Restore(ctx context.Context, a accounts.Account, in RestoreForm) (records.Entry, error) {
	if a.Role != accounts.Administrator {
		return records.Entry{}, accounts.ErrForbidden
	}
	original, ok := builtIn(in.ID)
	if !ok {
		return records.Entry{}, plugin.Refuse(http.StatusNotFound, "Choose a built-in template")
	}
	var restored records.Entry
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		record, err := records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+" FROM library_items WHERE owner_id=0 AND kind='styles' AND id=?", original.ID))
		if errors.Is(err, sql.ErrNoRows) {
			record, err = records.Entry{Data: json.RawMessage("{}")}, nil
		}
		if err != nil {
			return err
		}
		if record.Version != in.Version {
			return records.ErrConflict
		}
		next := withWording(record, original)
		next.Review = in.Review
		restored, err = records.Save(ctx, tx, next, a.ID)
		return err
	})
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	s.Changed(ctx, core.ItemSaved, restored)
	return restored, nil
}
