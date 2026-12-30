package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

// MediaPromptHistory is the history an item's job left it. For one made before steps were kept it
// is what is known: what was asked for, any switch and what was sent.
func (s *Store) MediaPromptHistory(ctx context.Context, account, id int64) (provenance.PromptHistory, error) {
	var column, settings string
	var asked, model, fallback string
	err := s.ReadDB.QueryRowContext(ctx, "SELECT prompt_history, prompt, model, fallback, settings FROM media WHERE account_id = ? AND id = ? AND deleted_at IS NULL",
		account, id).Scan(&column, &asked, &model, &fallback, &settings)
	if err != nil {
		return nil, err
	}
	if column != "[]" {
		return provenance.ReadPromptHistory(column)
	}
	var made provenance.Settings
	if err := json.Unmarshal([]byte(settings), &made); err != nil {
		return nil, err
	}
	if asked == "" || fallback == "" && made.Sent == "" && made.SentNegative == "" {
		return nil, nil
	}
	h := provenance.PromptHistory{{Step: provenance.StepAsked, Prompt: asked, Negative: made.Negative}}
	if fallback != "" {
		h = h.With(provenance.PromptStep{Step: provenance.StepSwitched, Model: model, Detail: fallback})
	}
	sent := provenance.PromptStep{Step: provenance.StepSent, Model: model, Prompt: asked, Negative: made.Negative}
	if made.Sent != "" {
		sent.Prompt = made.Sent
	}
	if made.SentNegative != "" {
		sent.Negative = made.SentNegative
	}
	return h.With(sent), nil
}

// TrailPromptHistory is the history of the newest item on an Iterate trail asked for with a prompt.
func (s *Store) TrailPromptHistory(ctx context.Context, account int64, trail, prompt string) (provenance.PromptHistory, error) {
	id, err := s.trailItem(ctx, account, trail, prompt)
	if err != nil || id == 0 {
		return nil, err
	}
	return s.MediaPromptHistory(ctx, account, id)
}

// TrailCharacters are who the newest item on an Iterate trail asked for with a prompt shows.
func (s *Store) TrailCharacters(ctx context.Context, account int64, trail, prompt string) ([]int64, error) {
	id, err := s.trailItem(ctx, account, trail, prompt)
	if err != nil || id == 0 {
		return nil, err
	}
	return s.ShownCharacters(ctx, Job{AccountID: account, ParentID: &id})
}

// trailItem is the newest item on an Iterate trail asked for with a prompt, 0 for none. Naming the
// reference as set lets media_origin_ref, which indexes only set ones, find the trail.
func (s *Store) trailItem(ctx context.Context, account int64, trail, prompt string) (id int64, err error) {
	err = s.ReadDB.QueryRowContext(ctx, `SELECT id FROM media INDEXED BY media_origin_ref
		WHERE account_id = ? AND origin_ref = ? AND origin_ref <> '' AND prompt = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`,
		account, trail, strings.TrimSpace(prompt)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return id, err
}

// JobPromptHistory is a job's history so far, empty for one from before steps were kept.
func (s *Store) JobPromptHistory(ctx context.Context, account, id int64) (provenance.PromptHistory, error) {
	var column string
	if err := s.ReadDB.QueryRowContext(ctx, "SELECT prompt_history FROM jobs WHERE account_id = ? AND id = ?", account, id).Scan(&column); err != nil {
		return nil, err
	}
	return provenance.ReadPromptHistory(column)
}

// SavePromptHistory records the steps a job's run made.
func (s *Store) SavePromptHistory(ctx context.Context, id int64, h provenance.PromptHistory) error {
	_, err := s.WriteDB.ExecContext(ctx, "UPDATE jobs SET prompt_history = ? WHERE id = ?", h.Column(), id)
	return err
}
