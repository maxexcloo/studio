package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// UsageDays is how many days of usage Administration › Users counts.
const UsageDays = 30

// OwnerStats is an account's gallery, the bytes its files take and what it made over the last
// UsageDays.
type OwnerStats struct {
	AccountID int64  `json:"accountId"`
	Name      string `json:"name"`
	Items     int64  `json:"items"`
	Images    int64  `json:"images"`
	Videos    int64  `json:"videos"`
	Bytes     int64  `json:"bytes"`
	Recent    Recent `json:"recent"`
	// Removed is an account removed with its gallery still stored, which Delete Gallery clears.
	Removed bool `json:"removed,omitempty"`
}

// Recent counts finished outputs, cloud jobs and the GPU time of local jobs.
type Recent struct {
	Images          int64 `json:"images"`
	Videos          int64 `json:"videos"`
	CloudJobs       int64 `json:"cloudJobs"`
	GPUMilliseconds int64 `json:"gpuMilliseconds"`
}

// OwnerStats lists every account, and every removed one that still holds media, with its visible
// gallery, the bytes of the files it holds (each file once) and its recent usage.
func (s *Store) OwnerStats(ctx context.Context, actor int64) ([]OwnerStats, error) {
	out := []OwnerStats{}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT a.id,a.name,
			  (SELECT count(*) FROM media m WHERE m.account_id=a.id AND m.hidden=0 AND m.deleted_at IS NULL AND m.kind='image'),
			  (SELECT count(*) FROM media m WHERE m.account_id=a.id AND m.hidden=0 AND m.deleted_at IS NULL AND m.kind='video'),
			  (SELECT coalesce(sum(size),0) FROM (SELECT max(coalesce(m.bytes,0)) AS size FROM media m
			      WHERE m.account_id=a.id AND m.deleted_at IS NULL GROUP BY m.path)),
			  a.deleted
			FROM accounts a WHERE a.deleted=0 OR EXISTS (SELECT 1 FROM media m WHERE m.account_id=a.id) ORDER BY a.id`)
		if err != nil {
			return err
		}
		out, err = database.Collect(rows, func(rows *sql.Rows) (OwnerStats, error) {
			var o OwnerStats
			if err := rows.Scan(&o.AccountID, &o.Name, &o.Images, &o.Videos, &o.Bytes, &o.Removed); err != nil {
				return o, err
			}
			o.Items = o.Images + o.Videos
			return o, nil
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	recent, err := s.recentByAccount(ctx, UsageDays)
	if err != nil {
		return nil, err
	}
	for i := range out {
		out[i].Recent = recent[out[i].AccountID]
	}
	return out, nil
}

// PurgedMedia is a purged item and the file it used.
type PurgedMedia struct {
	ID   int64
	Path string
}

// PurgeGalleryBatch deletes up to limit of an account's items, a removed account's included,
// recording their files as garbage for the caller or the reaper to remove.
func (s *Store) PurgeGalleryBatch(ctx context.Context, actor, account int64, limit int) ([]PurgedMedia, error) {
	var out []PurgedMedia
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", account).Scan(&account); err != nil {
			return err
		}
		var err error
		out, err = purgeGallery(ctx, tx, account, limit)
		return err
	})
	return out, err
}

func purgeGallery(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]PurgedMedia, error) {
	rows, err := tx.QueryContext(ctx, `DELETE FROM media WHERE id IN (SELECT id FROM media WHERE account_id=? LIMIT ?)
		RETURNING id,path`, account, limit)
	if err != nil {
		return nil, err
	}
	out, err := database.Collect(rows, func(rows *sql.Rows) (PurgedMedia, error) {
		var m PurgedMedia
		return m, rows.Scan(&m.ID, &m.Path)
	})
	if err != nil {
		return nil, err
	}
	for _, m := range out {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", m.Path); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// UnmeasuredMedia lists media stored before Studio recorded sizes.
func (s *Store) UnmeasuredMedia(ctx context.Context, limit int) ([]Media, error) {
	return s.galleryRows(ctx, selectPage+" WHERE bytes IS NULL AND deleted_at IS NULL ORDER BY id LIMIT ?", limit)
}

// UnsizedMedia lists media with an ID above after whose width or height is 0.
func (s *Store) UnsizedMedia(ctx context.Context, after int64, limit int) ([]Media, error) {
	return s.galleryRows(ctx, selectPage+" WHERE id > ? AND (width <= 0 OR height <= 0) AND deleted_at IS NULL ORDER BY id LIMIT ?", after, limit)
}

// SetMediaDimensions records each item's width and height.
func (s *Store) SetMediaDimensions(ctx context.Context, sizes map[int64][2]int) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		for id, size := range sizes {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET width=?, height=? WHERE id=?", size[0], size[1], id); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) SetMediaSizes(ctx context.Context, sizes map[int64]int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		for id, size := range sizes {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET bytes=? WHERE id=?", size, id); err != nil {
				return err
			}
		}
		return nil
	})
}

// FailedCounts counts each account's failed and cancelled jobs still listed.
func (s *Store) FailedCounts(ctx context.Context, actor int64) (map[int64]int64, error) {
	counts := map[int64]int64{}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT account_id,count(*) FROM jobs
			WHERE status IN ('failed','cancelled') AND archived_at IS NULL GROUP BY account_id`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, n int64
			if err := rows.Scan(&id, &n); err != nil {
				return err
			}
			counts[id] = n
		}
		return rows.Err()
	})
	return counts, err
}

// ClearFailed archives failed and cancelled jobs of one account, or of every account when owner
// is nil, and returns what it cleared by account.
func (s *Store) ClearFailed(ctx context.Context, actor int64, owner *int64) (map[int64]int64, error) {
	cleared := map[int64]int64{}
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `UPDATE jobs SET archived_at=?1 WHERE status IN ('failed','cancelled')
			AND archived_at IS NULL AND (?2 IS NULL OR account_id=?2) RETURNING account_id`, time.Now().UnixMilli(), owner)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			cleared[id]++
		}
		return rows.Err()
	})
	return cleared, err
}
