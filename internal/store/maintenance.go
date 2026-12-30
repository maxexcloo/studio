package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// UnfinishedCount counts queued, running and cancelling jobs.
func (s *Store) UnfinishedCount(ctx context.Context) (int, error) {
	var n int
	err := s.ReadDB.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE status IN ('queued','running','cancelling')").Scan(&n)
	return n, err
}

// AccountJob is a job with the account it belongs to, for administrators.
type AccountJob struct {
	Job
	AccountID int64  `json:"accountId"`
	Account   string `json:"account"`
	// Detail is the failure as reported, when it says more than the job's plain error.
	Detail string `json:"detail,omitempty"`
}

// OpenJobs lists every account's unfinished jobs, then the failed and cancelled ones still in the
// queue, at most 500. Dream's cancelled jobs are its own to clear, as a discarded card's.
func (s *Store) OpenJobs(ctx context.Context, actor int64) ([]AccountJob, error) {
	names := map[int64]string{}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT id,name FROM accounts")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var name string
			if err := rows.Scan(&id, &name); err != nil {
				return err
			}
			names[id] = name
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	jobs, err := s.jobs(ctx, jobsSummaryColumns, `WHERE archived_at IS NULL AND status IN ('queued','running','cancelling','failed','cancelled')
		AND NOT (origin='dream' AND status='cancelled') AND NOT `+provenance.UpgradeJobSQL+` ORDER BY status IN ('failed','cancelled'), id LIMIT 500`)
	out := make([]AccountJob, 0, len(jobs))
	for _, job := range jobs {
		detail := job.ErrorDetail
		if detail == job.Error {
			detail = ""
		}
		out = append(out, AccountJob{Job: job, AccountID: job.AccountID, Account: names[job.AccountID], Detail: detail})
	}
	return out, err
}

// ArchiveJobs takes an account's named failed and cancelled jobs out of the queue; their records stay.
func (s *Store) ArchiveJobs(ctx context.Context, account int64, ids []int64) (int64, error) {
	wanted, err := json.Marshal(ids)
	if err != nil {
		return 0, err
	}
	result, err := s.WriteDB.ExecContext(ctx, `UPDATE jobs SET archived_at=? WHERE account_id=? AND archived_at IS NULL
		AND status IN ('failed','cancelled') AND id IN (SELECT value FROM json_each(?))`, time.Now().UnixMilli(), account, string(wanted))
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}
