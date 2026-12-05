package library

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store"
)

func ImportedReferences(ctx context.Context, db *store.Store, ids []string, uncensored bool) (map[string]bool, error) {
	result := map[string]bool{}
	if len(ids) == 0 {
		return result, nil
	}
	keys, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	err = db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id FROM library_items WHERE owner_id=0
			AND kind IN ('profiles','loras') AND (? OR uncensored=0) AND id IN (SELECT value FROM json_each(?))`,
			uncensored, string(keys))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			result[id] = true
		}
		return rows.Err()
	})
	return result, err
}
