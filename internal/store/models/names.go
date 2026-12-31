package models

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"

	"github.com/maxexcloo/studio/internal/store/database"
)

// LibraryName is one spelling (Alias) a media item may hold of a model or LoRA, with the record it
// resolves to, that record's name and the base model a LoRA's record is made for.
type LibraryName struct {
	Kind, Alias, ID, Name, Base string
}

// NamesChanged says a model's or LoRA's record changed, before the names are rebuilt from it.
func (s *Store) NamesChanged() { s.names.Add(1) }

// ReplaceLibraryNames replaces every known spelling of models and LoRAs.
func (s *Store) ReplaceLibraryNames(ctx context.Context, names []LibraryName) error {
	defer s.names.Add(1)
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM library_names"); err != nil {
			return err
		}
		insert, err := tx.PrepareContext(ctx, "INSERT INTO library_names(kind, alias, id, name, base) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING")
		if err != nil {
			return err
		}
		defer insert.Close()
		for _, n := range names {
			if _, err := insert.ExecContext(ctx, n.Kind, n.Alias, n.ID, n.Name, n.Base); err != nil {
				return err
			}
		}
		return nil
	})
}

// MediaSpellings lists each model and LoRA spelling media hold, as a LibraryName's Kind and Alias.
func (s *Store) MediaSpellings(ctx context.Context) ([]LibraryName, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT DISTINCT 'model', model FROM media UNION SELECT DISTINCT 'lora', name FROM media_loras")
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(r *sql.Rows) (LibraryName, error) {
		var n LibraryName
		return n, r.Scan(&n.Kind, &n.Alias)
	})
}

// LibraryName is a model or LoRA as its record names it, else as given, as when a fault, which is
// logged, hides its name.
func (s *Store) LibraryName(ctx context.Context, kind, alias string) string {
	name := alias
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT coalesce(nullif(name,''), id) FROM library_names WHERE kind=? AND alias=?", kind, alias).Scan(&name)
	if err != nil && !errors.Is(err, sql.ErrNoRows) && ctx.Err() == nil {
		slog.Warn("read a Library name", "kind", kind, "alias", alias, "error", err)
	}
	return name
}

// LibraryNames maps every known alias of kind (model or lora) to its record's name, or those it read
// before a fault, which is logged.
func (s *Store) LibraryNames(ctx context.Context, kind string) map[string]string {
	out := map[string]string{}
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT alias, coalesce(nullif(name,''), id) FROM library_names WHERE kind=?", kind)
	if err == nil {
		_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
			var alias, name string
			err = rows.Scan(&alias, &name)
			out[alias] = name
			return none, err
		})
	}
	if err != nil && ctx.Err() == nil {
		slog.Warn("read the Library's names", "kind", kind, "error", err)
	}
	return out
}

// Resolved is the record a stored model or LoRA spelling names, else the spelling as stored.
func Resolved(kind, column string) string {
	return fmt.Sprintf("coalesce((SELECT id FROM library_names WHERE kind='%s' AND alias=%s), %s)", kind, column, column)
}

// MediaNames are an item's model and each of its LoRAs as their records name them, else as stored.
const MediaNames = `coalesce((SELECT coalesce(nullif(name,''), id) FROM library_names WHERE kind='model' AND alias=media.model), media.model),
	(SELECT json_group_object(l.name, coalesce(nullif(n.name,''), n.id, l.name)) FROM media_loras l
		LEFT JOIN library_names n ON n.kind='lora' AND n.alias=l.name WHERE l.media_id=media.id)`

// Names counts rebuilds of the names media's models and LoRAs go by.
func (s *Store) Names() int64 { return s.names.Load() }
