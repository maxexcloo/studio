package statistics

import (
	"context"
	"database/sql"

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
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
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
