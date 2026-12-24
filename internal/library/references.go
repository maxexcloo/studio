package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"maps"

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
			AND kind='loras' AND (? OR uncensored=0) AND id IN (SELECT value FROM json_each(?))`,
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

// Unoffered are the LoRAs Studio's own choices pass by: those the account may not use and those no
// administrator has reviewed.
func Unoffered(ctx context.Context, db *store.Store, a store.Account) (map[string]bool, error) {
	restricted, err := RestrictedLoRAs(ctx, db, a)
	if err != nil {
		return nil, err
	}
	unreviewed, err := db.Unreviewed(ctx, "loras")
	maps.Copy(restricted, unreviewed)
	return restricted, err
}

// RestrictedLoRAs are the LoRAs marked uncensored, which an account without Uncensored Models may
// not see or use; none for an account with it.
func RestrictedLoRAs(ctx context.Context, db *store.Store, a store.Account) (map[string]bool, error) {
	restricted := map[string]bool{}
	if a.Access.Features["uncensoredModels"] {
		return restricted, nil
	}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id FROM library_items WHERE owner_id=0 AND kind='loras' AND uncensored=1`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			restricted[id] = true
		}
		return rows.Err()
	})
	return restricted, err
}
