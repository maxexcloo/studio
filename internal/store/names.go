package store

import (
	"context"
	"database/sql"
	"fmt"
)

// LibraryName is one spelling (Alias) a media item may hold of a model or LoRA, with the record it
// resolves to and that record's name.
type LibraryName struct {
	Kind, Alias, ID, Name string
}

// ReplaceLibraryNames replaces every known spelling of models and LoRAs.
func (s *Store) ReplaceLibraryNames(ctx context.Context, names []LibraryName) error {
	defer s.names.Add(1)
	return s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM library_names"); err != nil {
			return err
		}
		insert, err := tx.PrepareContext(ctx, "INSERT INTO library_names VALUES (?,?,?,?) ON CONFLICT DO NOTHING")
		if err != nil {
			return err
		}
		defer insert.Close()
		for _, n := range names {
			if _, err := insert.ExecContext(ctx, n.Kind, n.Alias, n.ID, n.Name); err != nil {
				return err
			}
		}
		return nil
	})
}

// resolved is the record a stored model or LoRA spelling names, else the spelling as stored.
func resolved(kind, column string) string {
	return fmt.Sprintf("coalesce((SELECT id FROM library_names WHERE kind='%s' AND alias=%s), %s)", kind, column, column)
}

// mediaNames are an item's model and each of its LoRAs as their records name them, else as stored.
const mediaNames = `coalesce((SELECT coalesce(nullif(name,''), id) FROM library_names WHERE kind='model' AND alias=media.model), media.model),
	(SELECT json_group_object(l.name, coalesce(nullif(n.name,''), n.id, l.name)) FROM media_loras l
		LEFT JOIN library_names n ON n.kind='lora' AND n.alias=l.name WHERE l.media_id=media.id)`
