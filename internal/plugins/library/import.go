package library

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/store"
)

// Import preserves one stable identity per legacy record.
func Import(ctx context.Context, db *store.Store, records []Entry) error {
	if len(records) == 0 {
		return nil
	}
	if err := Migrate(ctx, db); err != nil {
		return err
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		for _, e := range records {
			_, err := tx.ExecContext(ctx, `INSERT INTO library_items VALUES (?,?,?,?,?,?,?,1)
				ON CONFLICT(owner_id,kind,id) DO UPDATE SET name=excluded.name,description=excluded.description,
				data=excluded.data,uncensored=excluded.uncensored,version=library_items.version+1
				WHERE library_items.name<>excluded.name OR library_items.description<>excluded.description
				OR library_items.data<>excluded.data OR library_items.uncensored<>excluded.uncensored`,
				e.Owner, e.Kind, e.ID, e.Name, e.Description, string(e.Data), e.Uncensored)
			if err != nil {
				return err
			}
			if e.Kind == modelKind && e.Uncensored {
				if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO restricted_models VALUES (?)", e.ID); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
