package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// ErrLegacyDeleted reports a legacy gallery row whose media was deleted in Studio, which the sync leaves deleted.
var ErrLegacyDeleted = errors.New("Studio deleted this legacy media")

// LegacyRef identifies a legacy gallery row and the hash of what Studio last imported from it.
type LegacyRef struct{ Key, ItemID, Hash string }

// LegacyDescribed marks a caption imported from legacy, so only an Outdated or All pass redoes it.
const LegacyDescribed = "legacy"

type LegacyMedia struct {
	ID         int64
	Hash, Path string
	Deleted    bool
}

func (s *Store) ImportMedia(ctx context.Context, ref LegacyRef, item *Media) (string, error) {
	var previous string
	err := s.Write(ctx, func(tx *sql.Tx) error {
		var deleted bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM legacy_tombstones WHERE legacy_key=?)", ref.Key).Scan(&deleted); err != nil {
			return err
		}
		if deleted {
			return ErrLegacyDeleted
		}
		err := tx.QueryRowContext(ctx, "SELECT path FROM media WHERE legacy_key=?", ref.Key).Scan(&previous)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		tags, described := "[]", ""
		if item.Caption != "" {
			data, err := json.Marshal(item.Tags)
			if err != nil {
				return err
			}
			tags, described = string(data), LegacyDescribed
		}
		// Without a legacy caption, Studio keeps its own description.
		err = tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,title,notes,verdict,
			legacy_key,legacy_item_id,legacy_hash,bytes,origin,origin_ref,origin_detail,action,caption,tags,described)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,nullif(?,''),?,nullif(?,0),?,?,?,?,?,?,?) ON CONFLICT(legacy_key) DO UPDATE SET
			account_id=excluded.account_id,kind=excluded.kind,path=excluded.path,width=excluded.width,height=excluded.height,
			duration=excluded.duration,mime=excluded.mime,prompt=excluded.prompt,model=excluded.model,params=excluded.params,
			set_id=excluded.set_id,created_at=excluded.created_at,title=excluded.title,notes=excluded.notes,legacy_item_id=excluded.legacy_item_id,
			legacy_hash=excluded.legacy_hash,bytes=excluded.bytes,origin=excluded.origin,origin_ref=excluded.origin_ref,
			origin_detail=excluded.origin_detail,action=excluded.action,
			caption=iif(excluded.caption = '', media.caption, excluded.caption),tags=iif(excluded.caption = '', media.tags, excluded.tags),
			described=iif(excluded.caption = '', media.described, excluded.described),
			verdict=CASE WHEN EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=media.id) THEN media.verdict ELSE excluded.verdict END
			RETURNING id`, item.AccountID, item.Kind, item.Path, item.Width, item.Height, item.Duration, item.MIME, item.Prompt, item.Model,
			string(item.Params), item.SetID, item.CreatedAt, item.Title, item.Notes, item.Verdict, ref.Key, ref.ItemID, ref.Hash, item.Bytes,
			cmp.Or(item.Origin, OriginComposer), item.OriginRef, item.OriginDetail, item.Action, item.Caption, tags, described).Scan(&item.ID)
		if err != nil {
			return err
		}
		item.Fallback = fallback(item.Params)
		if _, err := tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path=?", item.Path); err != nil {
			return err
		}
		if previous != "" && previous != item.Path {
			_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", previous)
			return err
		}
		return nil
	})
	return previous, err
}

// LegacyMedia maps each imported legacy gallery key to its media, or marks it deleted in Studio.
func (s *Store) LegacyMedia(ctx context.Context) (map[string]LegacyMedia, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT legacy_key,id,coalesce(legacy_hash,''),path,0 FROM media WHERE legacy_key IS NOT NULL
		UNION ALL SELECT legacy_key,0,'','',1 FROM legacy_tombstones`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]LegacyMedia{}
	for rows.Next() {
		var key string
		var m LegacyMedia
		if err := rows.Scan(&key, &m.ID, &m.Hash, &m.Path, &m.Deleted); err != nil {
			return nil, err
		}
		out[key] = m
	}
	return out, rows.Err()
}

// RemoveLegacyMedia deletes media referenced in the legacy folder and tombstones whose legacy
// gallery row is gone, and queues their files. Copies in Studio's storage stay.
func (s *Store) RemoveLegacyMedia(ctx context.Context, keep []string) ([]Media, error) {
	keys, err := json.Marshal(keep)
	if err != nil {
		return nil, err
	}
	var removed []Media
	err = s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM legacy_tombstones WHERE legacy_key NOT IN (SELECT value FROM json_each(?))", string(keys)); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `DELETE FROM media WHERE legacy_key IS NOT NULL AND path LIKE 'legacy:%'
			AND legacy_key NOT IN (SELECT value FROM json_each(?)) RETURNING id,account_id,path`, string(keys))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var m Media
			if err := rows.Scan(&m.ID, &m.AccountID, &m.Path); err != nil {
				return err
			}
			removed = append(removed, m)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, m := range removed {
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", m.Path); err != nil {
				return err
			}
		}
		return nil
	})
	return removed, err
}

// LegacyPaths lists the originals media name in the legacy media folder, of hidden and trashed
// media too.
func (s *Store) LegacyPaths(ctx context.Context) ([]string, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT DISTINCT path FROM media WHERE path LIKE 'legacy:%' ORDER BY path")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var paths []string
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}

// MoveMedia points the media naming the original at from to its copy at to, of bytes with its thumbnail.
func (s *Store) MoveMedia(ctx context.Context, from, to string, bytes int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE media SET path=?, bytes=? WHERE path=?", to, bytes, from); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path=?", to)
		return err
	})
}
