package jobs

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
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE status IN ('queued','running','cancelling')").Scan(&n)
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

// openJob matches a job an administrator sees whoever's it is: one unfinished, or failed or cancelled and still in
// the queue. Dream's cancelled jobs are its own to clear, as a discarded card's.
const openJob = `(archived_at IS NULL AND status IN ('queued','running','cancelling','failed','cancelled')
	AND NOT (origin='dream' AND status='cancelled') AND NOT ` + provenance.UpgradeJobSQL + `)`

// OpenJobs lists every account's unfinished jobs, then the failed and cancelled ones still in the
// queue, at most 500.
func (s *Store) OpenJobs(ctx context.Context, actor int64) ([]AccountJob, error) {
	names := map[int64]string{}
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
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
	jobs, err := s.jobs(ctx, jobsSummaryColumns, `WHERE `+openJob+` ORDER BY status IN ('failed','cancelled'), id LIMIT 500`)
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
	result, err := s.db.WriteDB.ExecContext(ctx, `UPDATE jobs SET archived_at=? WHERE account_id=? AND archived_at IS NULL
		AND status IN ('failed','cancelled') AND id IN (SELECT value FROM json_each(?))`, time.Now().UnixMilli(), account, string(wanted))
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// FailedCounts counts each account's failed and cancelled jobs still listed.
func (s *Store) FailedCounts(ctx context.Context, actor int64) (map[int64]int64, error) {
	counts := map[int64]int64{}
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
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
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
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
