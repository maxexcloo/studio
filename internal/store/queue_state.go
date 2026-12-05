package store

import (
	"context"
	"time"
)

type QueueState struct {
	Paused  bool `json:"paused"`
	Queued  int  `json:"queued"`
	Running int  `json:"running"`
	Failed  int  `json:"failed"`
}

func (s *Store) QueueState(ctx context.Context, account int64) (QueueState, error) {
	var state QueueState
	err := s.read.QueryRowContext(ctx, `SELECT coalesce((SELECT paused FROM queue_controls WHERE account_id=?1),0),
	  coalesce(sum(status='queued'),0),coalesce(sum(status IN ('running','cancelling')),0),coalesce(sum(status='failed'),0)
	  FROM jobs WHERE account_id=?1 AND archived_at IS NULL AND status IN ('queued','running','cancelling','failed')`, account).
		Scan(&state.Paused, &state.Queued, &state.Running, &state.Failed)
	return state, err
}

func (s *Store) QueuePaused(ctx context.Context, account int64) (bool, error) {
	var paused bool
	err := s.read.QueryRowContext(ctx, `SELECT coalesce((SELECT paused FROM queue_controls WHERE account_id=?),0)`, account).Scan(&paused)
	return paused, err
}

func (s *Store) SetQueuePaused(ctx context.Context, account int64, paused bool) error {
	_, err := s.write.ExecContext(ctx, `INSERT INTO queue_controls VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused`, account, paused)
	return err
}

func (s *Store) Waiting(ctx context.Context, account int64) ([]Job, error) {
	return s.jobs(ctx, jobColumns, `WHERE account_id=? AND status='queued' ORDER BY queue_position,id`, account)
}

func (s *Store) MoveWaiting(ctx context.Context, account, id int64, position int) (Job, error) {
	return scanJob(s.write.QueryRowContext(ctx, `UPDATE jobs SET queue_position=?,updated_at=? WHERE
		account_id=? AND id=? AND status='queued' RETURNING `+jobSummaryColumns, position, time.Now().UnixMilli(), account, id))
}

func (s *Store) JobRequest(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.read.QueryRowContext(ctx, `SELECT `+jobColumns+` FROM jobs WHERE account_id=? AND id=?`, account, id))
}

func (s *Store) ArchiveFailed(ctx context.Context, account int64) (int64, error) {
	result, err := s.write.ExecContext(ctx, `UPDATE jobs SET archived_at=? WHERE account_id=? AND status='failed' AND archived_at IS NULL`,
		time.Now().UnixMilli(), account)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}
