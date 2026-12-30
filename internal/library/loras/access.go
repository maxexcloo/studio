package loras

import (
	"context"
	"database/sql"
	"encoding/json"
	"maps"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Imported are those of ids that have a LoRA record.
func Imported(ctx context.Context, db *store.Store, ids []string, uncensored bool) (map[string]bool, error) {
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

// ImportedVersions maps Civitai version IDs to their Library LoRA IDs, so renamed or
// subfolder-installed LoRAs stay linked to their Civitai versions.
func ImportedVersions(ctx context.Context, db *store.Store, versions []int64, uncensored bool) (map[int64]string, error) {
	result := map[int64]string{}
	if len(versions) == 0 {
		return result, nil
	}
	keys, err := json.Marshal(versions)
	if err != nil {
		return nil, err
	}
	err = db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT version_id, id FROM library_items WHERE owner_id=0
			AND kind='loras' AND (? OR uncensored=0) AND version_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
			uncensored, string(keys))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var version int64
			var id string
			if err := rows.Scan(&version, &id); err != nil {
				return err
			}
			if result[version] == "" {
				result[version] = id
			}
		}
		return rows.Err()
	})
	return result, err
}

// Unoffered are the LoRAs Studio's own choices pass by: those the account may not use and those no
// administrator has reviewed.
func Unoffered(ctx context.Context, db *store.Store, a accounts.Account) (map[string]bool, error) {
	restricted, err := Restricted(ctx, db, a)
	if err != nil {
		return nil, err
	}
	unreviewed, err := db.Models.Unreviewed(ctx, "loras")
	maps.Copy(restricted, unreviewed)
	return restricted, err
}

// Restricted are the LoRAs marked uncensored, which an account without Uncensored Models may
// not see or use; none for an account with it.
func Restricted(ctx context.Context, db *store.Store, a accounts.Account) (map[string]bool, error) {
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
