package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/library"
)

// pruneAllowed refuses removals that look like an emptied or swapped legacy source rather than
// deletions. A pass removes up to 5 records of a kind freely; more only while they are at most
// 5% of the records Studio holds of that kind, and never more than 50.
func pruneAllowed(held, removing int) bool {
	return removing <= 5 || (removing <= 50 && removing*20 <= held)
}

// withhold reports removals a pass refused, which an administrator resolves in legacy.
func (i *importer) withhold(records string, held, removing int) {
	slog.Warn("Withhold legacy removals", "records", records, "removing", removing, "held", held)
	i.mismatch("removals withheld: "+records, "")
}

// prune mirrors deletions: records Studio imported from legacy rows that are gone are
// removed. Accounts and models, which may be Studio's own, stay, as do Library records
// whose legacy source file is missing.
func (i *importer) prune(ctx context.Context, records []library.Entry) error {
	if i.stats.GalleryRows == 0 {
		i.withhold("legacy gallery is empty", 0, 0)
		return nil
	}
	seen := make(map[string]bool, len(i.seen))
	for _, key := range i.seen {
		seen[key] = true
	}
	var held, removing int
	for key, m := range i.known {
		if !m.Deleted && strings.HasPrefix(m.Path, media.LegacyPrefix) {
			held++
			if !seen[key] {
				removing++
			}
		}
	}
	if pruneAllowed(held, removing) {
		removed, err := i.files.RemoveLegacy(ctx, i.seen)
		i.stats.Removed += removed
		if err != nil {
			return err
		}
	} else {
		i.withhold("media", held, removing)
	}
	history := make([]string, 0, len(i.history))
	for _, r := range i.history {
		history = append(history, r.key)
	}
	sets := make([][2]any, 0, len(i.sets))
	for ref := range i.sets {
		sets = append(sets, [2]any{ref.owner, ref.id})
	}
	entries := make([][3]any, 0, len(records))
	for _, e := range records {
		entries = append(entries, [3]any{e.Owner, e.Kind, e.ID})
	}
	if err := library.Migrate(ctx, i.db); err != nil {
		return err
	}
	if err := compare.Migrate(ctx, i.db); err != nil {
		return err
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		for _, q := range []struct {
			records, kind, table, scope, gone, key string
			args                                   []any
		}{
			{"history", "", "legacy_import_records", "1", "source_key NOT IN (SELECT value FROM json_each(?1))", "''", []any{history}},
			{"saved views", "view", "gallery_views", "id LIKE 'legacy:%'", `NOT EXISTS (SELECT 1 FROM json_each(?1)
				WHERE value->>0=gallery_views.account_id AND value->>1=gallery_views.id)`, "account_id||':'||id", []any{i.views}},
			{"set titles", "set", "set_titles", "set_id LIKE 'legacy:set:%'", `NOT EXISTS (SELECT 1 FROM json_each(?1)
				WHERE value->>0=set_titles.account_id AND value->>1=set_titles.set_id)`, "account_id||':'||set_id", []any{sets}},
			{"Library", "library", "library_items", `id LIKE 'legacy:%' AND NOT EXISTS (SELECT 1 FROM json_each(?2)
				WHERE value->>0=library_items.kind AND substr(library_items.id,1,length(value->>1))=value->>1)`, `NOT EXISTS (SELECT 1 FROM json_each(?1)
				WHERE value->>0=library_items.owner_id AND value->>1=library_items.kind AND value->>2=library_items.id)`,
				"owner_id||':'||kind||':'||id", []any{entries, i.unknown}},
			{"share links", "share", "media_shares", "id LIKE 'legacy:%'", "id NOT IN (SELECT value FROM json_each(?1))", "id", []any{i.links}},
			{"comparisons", "comparison", "comparisons", "legacy_key IS NOT NULL", "legacy_key NOT IN (SELECT value FROM json_each(?1))", "legacy_key", []any{i.compared}},
		} {
			args := make([]any, len(q.args))
			for n, arg := range q.args {
				data, err := json.Marshal(arg)
				if err != nil {
					return err
				}
				args[n] = string(data)
			}
			var held, removing int
			if err := tx.QueryRowContext(ctx, "SELECT count(*), count(*) FILTER (WHERE "+q.gone+") FROM "+q.table+" WHERE "+q.scope,
				args...).Scan(&held, &removing); err != nil {
				return err
			}
			if !pruneAllowed(held, removing) {
				i.withhold(q.records, held, removing)
				continue
			}
			rows, err := tx.QueryContext(ctx, "DELETE FROM "+q.table+" WHERE "+q.scope+" AND "+q.gone+" RETURNING "+q.key, args...)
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
			// A record legacy brings back must apply again.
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
