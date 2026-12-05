package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/plugins/library"
)

// prune mirrors deletions: records Studio imported from legacy rows that are gone are
// removed. Accounts and models, which may be Studio's own, stay.
func (i *importer) prune(ctx context.Context, records []library.Entry) error {
	removed, err := i.files.RemoveLegacy(ctx, i.seen)
	i.stats.Removed += removed
	if err != nil {
		return err
	}
	history := make([]string, 0, len(i.history))
	for _, r := range i.history {
		history = append(history, r.key)
	}
	entries := make([][3]any, 0, len(records))
	for _, e := range records {
		entries = append(entries, [3]any{e.Owner, e.Kind, e.ID})
	}
	if err := library.Migrate(ctx, i.db); err != nil {
		return err
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		for _, q := range []struct {
			kind, query string
			keep        any
		}{
			{"", "DELETE FROM legacy_import_records WHERE source_key NOT IN (SELECT value FROM json_each(?)) RETURNING ''", history},
			{"view", `DELETE FROM gallery_views WHERE id LIKE 'legacy:%' AND NOT EXISTS (SELECT 1 FROM json_each(?)
				WHERE value->>0=gallery_views.account_id AND value->>1=gallery_views.id) RETURNING account_id||':'||id`, i.views},
			{"library", `DELETE FROM library_items WHERE id LIKE 'legacy:%' AND NOT EXISTS (SELECT 1 FROM json_each(?)
				WHERE value->>0=library_items.owner_id AND value->>1=library_items.kind AND value->>2=library_items.id)
				RETURNING owner_id||':'||kind||':'||id`, entries},
		} {
			keep, err := json.Marshal(q.keep)
			if err != nil {
				return err
			}
			rows, err := tx.QueryContext(ctx, q.query, string(keep))
			if err != nil {
				return err
			}
			var gone []string
			for rows.Next() {
				var key string
				if err := rows.Scan(&key); err != nil {
					rows.Close()
					return err
				}
				gone = append(gone, key)
			}
			if err := errors.Join(rows.Err(), rows.Close()); err != nil {
				return err
			}
			i.stats.Removed += len(gone)
			// A row legacy brings back must apply again.
			if q.kind != "" && len(gone) > 0 {
				keys, err := json.Marshal(gone)
				if err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "DELETE FROM legacy_hashes WHERE kind=? AND key IN (SELECT value FROM json_each(?))", q.kind, string(keys)); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
