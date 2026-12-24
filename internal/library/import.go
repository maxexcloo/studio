package library

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/store"
)

// Import saves records by owner, kind and ID, bumping a record's version only when it changed and
// leaving what it changes Not Reviewed.
func Import(ctx context.Context, db *store.Store, records []Entry) error {
	if len(records) == 0 {
		return nil
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		for _, e := range records {
			_, err := tx.ExecContext(ctx, createItem+` ON CONFLICT(owner_id,kind,id) DO UPDATE SET name=excluded.name,description=excluded.description,
				data=excluded.data,uncensored=excluded.uncensored,version=library_items.version+1,reviewed_at=NULL,reviewed_by=NULL,reviewed_version=NULL
				WHERE library_items.name<>excluded.name OR library_items.description<>excluded.description
				OR library_items.data<>excluded.data OR library_items.uncensored<>excluded.uncensored`,
				e.Owner, e.Kind, e.ID, e.Name, e.Description, string(e.Data), e.Uncensored)
			if err != nil {
				return err
			}
			if err := describeModel(ctx, tx, e); err != nil {
				return err
			}
		}
		return nil
	})
}
