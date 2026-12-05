package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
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
		defer rows.Close()
		for rows.Next() {
			var t UsageTotal
			if err := rows.Scan(&t.Action, &t.Surface, &t.Outcome, &t.Wait, &t.Count); err != nil {
				return err
			}
			totals = append(totals, t)
		}
		return rows.Err()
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

// Setting reads an administrator's runtime setting into target, leaving it unchanged when unset.
func (s *Store) Setting(ctx context.Context, key string, target any) error {
	var raw string
	err := s.read.QueryRowContext(ctx, "SELECT value FROM studio_settings WHERE key=?", key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), target)
}

func (s *Store) SaveSetting(ctx context.Context, actor int64, key string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO studio_settings VALUES (?,?)
			ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, string(raw))
		return err
	})
}

// OwnerStats is an account's gallery and what it made over the last UsageDays.
type OwnerStats struct {
	Items     int64    `json:"items"`
	Images    int64    `json:"images"`
	Videos    int64    `json:"videos"`
	Bytes     int64    `json:"bytes"`
	Recent    Recent   `json:"recent"`
	Paths     []string `json:"-"`
	AccountID int64    `json:"accountId"`
}

// Recent counts finished outputs, cloud jobs and the GPU time of local jobs.
type Recent struct {
	Images          int64 `json:"images"`
	Videos          int64 `json:"videos"`
	CloudJobs       int64 `json:"cloudJobs"`
	GPUMilliseconds int64 `json:"gpuMilliseconds"`
}

// OwnerStats lists each account's visible gallery, the files it holds (trash included, as they
// stay on disk until purged) and its recent usage. Sizes are the caller's to measure.
func (s *Store) OwnerStats(ctx context.Context, actor int64, now time.Time) (map[int64]*OwnerStats, error) {
	out := map[int64]*OwnerStats{}
	owner := func(id int64) *OwnerStats {
		if out[id] == nil {
			out[id] = &OwnerStats{AccountID: id, Paths: []string{}}
		}
		return out[id]
	}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT m.account_id,m.path,m.hidden=0 AND m.deleted_at IS NULL,m.kind
			FROM media m JOIN accounts a ON a.id=m.account_id WHERE a.deleted=0`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var path, kind string
			var visible bool
			if err := rows.Scan(&id, &path, &visible, &kind); err != nil {
				return err
			}
			o := owner(id)
			o.Paths = append(o.Paths, path)
			if visible {
				o.Items++
				if kind == "video" {
					o.Videos++
				} else {
					o.Images++
				}
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		recent, err := tx.QueryContext(ctx, `SELECT j.account_id,
			  sum(CASE WHEN j.kind LIKE '%video' THEN 0 ELSE json_array_length(j.result_ids) END),
			  sum(CASE WHEN j.kind LIKE '%video' THEN json_array_length(j.result_ids) ELSE 0 END),
			  sum(j.kind LIKE 'cloud.%'),
			  sum(CASE WHEN j.kind NOT LIKE 'cloud.%' AND j.updated_at>j.started_at THEN j.updated_at-j.started_at ELSE 0 END)
			FROM jobs j JOIN accounts a ON a.id=j.account_id
			WHERE a.deleted=0 AND j.status='done' AND j.created_at>=? GROUP BY j.account_id`,
			now.Add(-UsageDays*24*time.Hour).UnixMilli())
		if err != nil {
			return err
		}
		defer recent.Close()
		for recent.Next() {
			var id int64
			var r Recent
			if err := recent.Scan(&id, &r.Images, &r.Videos, &r.CloudJobs, &r.GPUMilliseconds); err != nil {
				return err
			}
			owner(id).Recent = r
		}
		return recent.Err()
	})
	return out, err
}

// ExpireGallery moves every item an account has to the end of its trash retention, for the
// reaper to purge with its files. It returns how many items it took.
func (s *Store) ExpireGallery(ctx context.Context, actor, account int64, expired time.Time) (int64, error) {
	var n int64
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=? AND deleted=0", account).Scan(&account); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `UPDATE media SET deleted_at=? WHERE account_id=?
			AND (deleted_at IS NULL OR deleted_at>?)`, expired.UnixMilli(), account, expired.UnixMilli())
		if err != nil {
			return err
		}
		n, err = result.RowsAffected()
		return err
	})
	return n, err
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
