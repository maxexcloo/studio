package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// UsageDays is how many days of usage statistics Studio keeps.
const UsageDays = 30

// UsageEvent is one counted action from Studio's interface, without any account or content.
type UsageEvent struct {
	Action  string `json:"action"`
	Surface string `json:"surface"`
	Outcome string `json:"outcome"`
	Wait    string `json:"wait"`
}

type UsageTotal struct {
	UsageEvent
	Count int64 `json:"count"`
}

func usageStart(now time.Time) int64 { return now.UTC().Unix()/86400 - UsageDays + 1 }

// RecordUsage counts an event and drops days that left the window, so statistics prune as they grow.
func (s *Store) RecordUsage(ctx context.Context, e UsageEvent, now time.Time) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM usage_statistics WHERE day < ?", usageStart(now)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO usage_statistics(day,action,surface,outcome,wait) VALUES (?,?,?,?,?)
			ON CONFLICT(day,action,surface,outcome,wait) DO UPDATE SET count=count+1`,
			now.UTC().Unix()/86400, e.Action, e.Surface, e.Outcome, e.Wait)
		return err
	})
}

func (s *Store) UsageTotals(ctx context.Context, actor int64, now time.Time) ([]UsageTotal, error) {
	totals := []UsageTotal{}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT action,surface,outcome,wait,sum(count) FROM usage_statistics
			WHERE day >= ? GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`, usageStart(now))
		if err != nil {
			return err
		}
		totals, err = Collect(rows, func(rows *sql.Rows) (UsageTotal, error) {
			var t UsageTotal
			err := rows.Scan(&t.Action, &t.Surface, &t.Outcome, &t.Wait, &t.Count)
			return t, err
		})
		return err
	})
	return totals, err
}

func (s *Store) ClearUsage(ctx context.Context, actor int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM usage_statistics")
		return err
	})
}

// ErrStale is a settings change made over a version that has since changed.
var ErrStale = errors.New("The setting changed since you read it; read it again")

// Setting reads an administrator's runtime setting into target, leaving it unchanged when unset,
// and returns its version, 0 while unset.
func (s *Store) Setting(ctx context.Context, key string, target any) (int64, error) {
	var raw string
	var version int64
	err := s.read.QueryRowContext(ctx, "SELECT value,version FROM studio_settings WHERE key=?", key).Scan(&raw, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return version, json.Unmarshal([]byte(raw), target)
}

// SaveSetting saves an administrator's runtime setting. Given a version, it saves only over that
// version and otherwise fails with ErrStale.
func (s *Store) SaveSetting(ctx context.Context, actor int64, key string, value any, version *int64) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if version != nil {
			var current int64
			if err := tx.QueryRowContext(ctx, "SELECT coalesce((SELECT version FROM studio_settings WHERE key=?),0)", key).Scan(&current); err != nil {
				return err
			}
			if current != *version {
				return ErrStale
			}
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO studio_settings(key,value) VALUES (?,?)
			ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=version+1`, key, string(raw))
		return err
	})
}

// Settings reads every stored runtime setting as JSON by key.
func (s *Store) Settings(ctx context.Context) (map[string]json.RawMessage, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT key,value FROM studio_settings")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]json.RawMessage{}
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return nil, err
		}
		out[key] = json.RawMessage(value)
	}
	return out, rows.Err()
}

// KeepSettings stores runtime settings as Studio's own record of them, without an actor.
func (s *Store) KeepSettings(ctx context.Context, values map[string]json.RawMessage) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		for key, value := range values {
			if _, err := tx.ExecContext(ctx, `INSERT INTO studio_settings(key,value) VALUES (?,?)
				ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=version+1`, key, string(value)); err != nil {
				return err
			}
		}
		return nil
	})
}

// ClearSetting removes an administrator's runtime setting.
func (s *Store) ClearSetting(ctx context.Context, actor int64, key string) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM studio_settings WHERE key=?", key)
		return err
	})
}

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
// gallery, the bytes of the files it holds (trash included, each file once) and its recent usage.
func (s *Store) OwnerStats(ctx context.Context, actor int64) ([]OwnerStats, error) {
	out := []OwnerStats{}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT a.id,a.name,
			  (SELECT count(*) FROM media m WHERE m.account_id=a.id AND m.hidden=0 AND m.deleted_at IS NULL AND m.kind='image'),
			  (SELECT count(*) FROM media m WHERE m.account_id=a.id AND m.hidden=0 AND m.deleted_at IS NULL AND m.kind='video'),
			  (SELECT coalesce(sum(size),0) FROM (SELECT max(coalesce(m.bytes,0)) AS size FROM media m
			      WHERE m.account_id=a.id GROUP BY m.path)),
			  a.deleted
			FROM accounts a WHERE a.deleted=0 OR EXISTS (SELECT 1 FROM media m WHERE m.account_id=a.id) ORDER BY a.id`)
		if err != nil {
			return err
		}
		out, err = Collect(rows, func(rows *sql.Rows) (OwnerStats, error) {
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
	for i := range out {
		usage, err := s.Usage(ctx, out[i].AccountID, UsageDays)
		if err != nil {
			return nil, err
		}
		r := &out[i].Recent
		for _, row := range usage {
			cloud := strings.HasPrefix(row.Kind, "cloud.")
			if strings.HasSuffix(row.Kind, "video") {
				r.Videos += row.Outputs
			} else {
				r.Images += row.Outputs
			}
			if cloud {
				r.CloudJobs += row.Completed
			} else {
				r.GPUMilliseconds += row.Milliseconds
			}
		}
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
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", account).Scan(&account); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `DELETE FROM media WHERE id IN (SELECT id FROM media WHERE account_id=? LIMIT ?)
			RETURNING id,path`, account, limit)
		if err != nil {
			return err
		}
		for rows.Next() {
			var m PurgedMedia
			if err := rows.Scan(&m.ID, &m.Path); err != nil {
				rows.Close()
				return err
			}
			out = append(out, m)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, m := range out {
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", m.Path); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

// UnmeasuredMedia lists media stored before Studio recorded sizes.
func (s *Store) UnmeasuredMedia(ctx context.Context, limit int) ([]Media, error) {
	return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media WHERE bytes IS NULL ORDER BY id LIMIT ?", limit)
}

// UnsizedMedia lists media with an ID above after whose width or height is 0.
func (s *Store) UnsizedMedia(ctx context.Context, after int64, limit int) ([]Media, error) {
	return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media WHERE id > ? AND (width <= 0 OR height <= 0) ORDER BY id LIMIT ?", after, limit)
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
		if err := requireAdmin(ctx, tx, actor); err != nil {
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
		if err := requireAdmin(ctx, tx, actor); err != nil {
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
