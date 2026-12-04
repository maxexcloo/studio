package store

import (
	"context"
	"encoding/json"
	"time"
)

type Job struct {
	ID         int64           `json:"id"`
	AccountID  int64           `json:"-"`
	Kind       string          `json:"kind"`
	Model      string          `json:"model"`
	Request    json.RawMessage `json:"request"`
	ParentID   *int64          `json:"parentId,omitempty"`
	Status     string          `json:"status"`
	Progress   int             `json:"progress"`
	Error      string          `json:"error,omitempty"`
	RadianceID string          `json:"-"`
	ResultIDs  []int64         `json:"resultIds"`
	CreatedAt  int64           `json:"createdAt"`
	UpdatedAt  int64           `json:"updatedAt"`
}

const jobColumns = "id, account_id, kind, model, request, parent_id, status, progress, error, radiance_id, result_ids, created_at, updated_at"

func scanJob(row scanner) (Job, error) {
	var j Job
	var request, results string
	err := row.Scan(&j.ID, &j.AccountID, &j.Kind, &j.Model, &request, &j.ParentID, &j.Status,
		&j.Progress, &j.Error, &j.RadianceID, &results, &j.CreatedAt, &j.UpdatedAt)
	j.Request = json.RawMessage(request)
	if err == nil {
		err = json.Unmarshal([]byte(results), &j.ResultIDs)
	}
	return j, err
}

func (s *Store) CreateJob(ctx context.Context, j Job) (Job, error) {
	now := time.Now().UnixMilli()
	return scanJob(s.write.QueryRowContext(ctx, `
		INSERT INTO jobs (account_id, kind, model, request, parent_id, status, created_at, updated_at)
		SELECT ?, ?, ?, ?, ?, 'queued', ?, ?
		WHERE ? IS NULL OR EXISTS (SELECT 1 FROM media WHERE id = ? AND account_id = ? AND deleted_at IS NULL)
		RETURNING `+jobColumns, j.AccountID, j.Kind, j.Model, string(j.Request), j.ParentID, now, now,
		j.ParentID, j.ParentID, j.AccountID))
}

func (s *Store) Job(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.read.QueryRowContext(ctx, "SELECT "+jobColumns+" FROM jobs WHERE account_id = ? AND id = ?", account, id))
}

func (s *Store) ListJobs(ctx context.Context, account, before int64, limit int) ([]Job, error) {
	return s.jobs(ctx, "WHERE account_id = ? AND id < ? ORDER BY id DESC LIMIT ?", account, before, limit)
}

func (s *Store) Unfinished(ctx context.Context) ([]Job, error) {
	return s.jobs(ctx, "WHERE status IN ('queued', 'running', 'cancelling') ORDER BY id")
}

func (s *Store) jobs(ctx context.Context, filter string, args ...any) ([]Job, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT "+jobColumns+" FROM jobs "+filter, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Job{}
	for rows.Next() {
		j, err := scanJob(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, j)
	}
	return list, rows.Err()
}

func (s *Store) UpdateJob(ctx context.Context, j Job) (Job, error) {
	return scanJob(s.write.QueryRowContext(ctx, `
		UPDATE jobs SET status = ?, progress = ?, error = ?, radiance_id = ?, updated_at = ?
		WHERE id = ? AND account_id = ? RETURNING `+jobColumns,
		j.Status, j.Progress, j.Error, j.RadianceID, time.Now().UnixMilli(), j.ID, j.AccountID))
}

func (s *Store) CompleteJob(ctx context.Context, j Job, results []Media) (Job, error) {
	tx, err := s.write.BeginTx(ctx, nil)
	if err != nil {
		return Job{}, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT parent_id FROM jobs WHERE id = ?", j.ID).Scan(&j.ParentID); err != nil {
		return Job{}, err
	}
	ids := make([]int64, 0, len(results))
	for i := range results {
		results[i].ParentID = j.ParentID
		if err := tx.QueryRowContext(ctx, "SELECT parent_id FROM jobs WHERE id = ?", j.ID).Scan(&results[i].ParentID); err != nil {
			return j, err
		}
		if err := insertMedia(ctx, tx, &results[i]); err != nil {
			return Job{}, err
		}
		ids = append(ids, results[i].ID)
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return Job{}, err
	}
	j, err = scanJob(tx.QueryRowContext(ctx, `
		UPDATE jobs SET status = 'done', progress = 100, result_ids = ?, updated_at = ?
		WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobColumns,
		string(data), time.Now().UnixMilli(), j.ID, j.AccountID))
	if err != nil {
		return Job{}, err
	}
	return j, tx.Commit()
}
