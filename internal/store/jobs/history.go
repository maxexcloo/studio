package jobs

import (
	"context"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

// TrailCharacters are who the newest item on an Iterate trail asked for with a prompt shows.
func (s *Store) TrailCharacters(ctx context.Context, account int64, trail, prompt string) ([]int64, error) {
	id, err := s.items.TrailItem(ctx, account, trail, prompt)
	if err != nil || id == 0 {
		return nil, err
	}
	return s.ShownCharacters(ctx, Job{AccountID: account, ParentID: &id})
}

// JobPromptHistory is a job's history so far, empty for one from before steps were kept.
func (s *Store) JobPromptHistory(ctx context.Context, account, id int64) (provenance.PromptHistory, error) {
	var column string
	if err := s.db.ReadDB.QueryRowContext(ctx, "SELECT prompt_history FROM jobs WHERE account_id = ? AND id = ?", account, id).Scan(&column); err != nil {
		return nil, err
	}
	return provenance.ReadPromptHistory(column)
}

// SavePromptHistory records the steps a job's run made.
func (s *Store) SavePromptHistory(ctx context.Context, id int64, h provenance.PromptHistory) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET prompt_history = ? WHERE id = ?", h.Column(), id)
	return err
}
