package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

// Preferences are the account's own settings; a patch changes only the fields it sets.
type Preferences struct {
	// GalleryWork is which unfinished work the gallery shows; unset means none.
	GalleryWork *GalleryWork `json:"galleryWork,omitempty"`
	// PromptHistory records submitted prompts for Recent; unset means on.
	PromptHistory *bool `json:"promptHistory,omitempty"`
	// TileCaptions shows captions on gallery tiles; unset means off.
	TileCaptions *bool `json:"tileCaptions,omitempty"`
}

// GalleryWork is the gallery's Unfinished Work choice: none, work in progress, or queued work too.
type GalleryWork string

const (
	GalleryWorkNone    GalleryWork = "none"
	GalleryWorkRunning GalleryWork = "running"
	GalleryWorkQueued  GalleryWork = "queued"
)

// ErrPreferences explains what a preference accepts.
var ErrPreferences = errors.New("Set galleryWork to none, running or queued")

// Valid reports whether every set preference holds one of its choices.
func (p Preferences) Valid() bool {
	return p.GalleryWork == nil || slices.Contains([]GalleryWork{GalleryWorkNone, GalleryWorkRunning, GalleryWorkQueued}, *p.GalleryWork)
}

func (s *Store) Preferences(ctx context.Context, account int64) (Preferences, error) {
	var raw string
	var out Preferences
	err := s.read.QueryRowContext(ctx, `SELECT value FROM account_preferences WHERE account_id=?`, account).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &out)
	}
	return out, err
}

func (s *Store) PatchPreferences(ctx context.Context, account int64, patch Preferences) (Preferences, error) {
	if !patch.Valid() {
		return Preferences{}, ErrPreferences
	}
	raw, err := json.Marshal(patch)
	if err != nil {
		return Preferences{}, err
	}
	var merged string
	err = s.write.QueryRowContext(ctx, `INSERT INTO account_preferences VALUES (?1,json_patch('{}',?2))
		ON CONFLICT(account_id) DO UPDATE SET value=json_patch(value,?2) RETURNING value`, account, string(raw)).Scan(&merged)
	var out Preferences
	if err == nil {
		err = json.Unmarshal([]byte(merged), &out)
	}
	return out, err
}

type SessionDevice struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"createdAt"`
	ExpiresAt int64  `json:"expiresAt"`
	Current   bool   `json:"current"`
}

func (s *Store) SessionDevices(ctx context.Context, account int64, current string) ([]SessionDevice, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT public_id,created_at,expires_at,token_hash=? FROM sessions
		WHERE account_id=? AND expires_at>? ORDER BY created_at DESC,public_id`, current, account, time.Now().Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SessionDevice{}
	for rows.Next() {
		var d SessionDevice
		if err := rows.Scan(&d.ID, &d.CreatedAt, &d.ExpiresAt, &d.Current); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) RevokeSessionDevice(ctx context.Context, account int64, id string) (string, error) {
	var hash string
	err := s.write.QueryRowContext(ctx, `DELETE FROM sessions WHERE account_id=? AND public_id=? RETURNING token_hash`, account, id).Scan(&hash)
	return hash, err
}

type PromptRecord struct {
	ID        int64  `json:"id"`
	Prompt    string `json:"prompt"`
	Model     string `json:"model"`
	Kind      string `json:"kind"`
	UpdatedAt int64  `json:"updatedAt"`
	Pinned    bool   `json:"pinned"`
}

func (s *Store) Prompts(ctx context.Context, account int64, q string) ([]PromptRecord, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT id,prompt,model,kind,updated_at,pinned FROM prompt_history
		WHERE account_id=? AND instr(lower(prompt),lower(?))>0 ORDER BY pinned DESC,updated_at DESC,id DESC LIMIT 100`, account, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PromptRecord{}
	for rows.Next() {
		var row PromptRecord
		if err := rows.Scan(&row.ID, &row.Prompt, &row.Model, &row.Kind, &row.UpdatedAt, &row.Pinned); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// RecordedPrompt reads the history row a submitted job's prompt left, if the account keeps one.
func (s *Store) RecordedPrompt(ctx context.Context, account int64, prompt string) (PromptRecord, error) {
	var row PromptRecord
	err := s.read.QueryRowContext(ctx, `SELECT id,prompt,model,kind,updated_at,pinned FROM prompt_history
		WHERE account_id=? AND prompt=?`, account, prompt).Scan(&row.ID, &row.Prompt, &row.Model, &row.Kind, &row.UpdatedAt, &row.Pinned)
	return row, err
}

func (s *Store) PinPrompt(ctx context.Context, account, id int64, pinned bool) (PromptRecord, error) {
	var row PromptRecord
	err := s.write.QueryRowContext(ctx, `UPDATE prompt_history SET pinned=? WHERE account_id=? AND id=?
		RETURNING id,prompt,model,kind,updated_at,pinned`, pinned, account, id).
		Scan(&row.ID, &row.Prompt, &row.Model, &row.Kind, &row.UpdatedAt, &row.Pinned)
	return row, err
}

func (s *Store) ForgetPrompt(ctx context.Context, account, id int64) error {
	return s.write.QueryRowContext(ctx, `DELETE FROM prompt_history WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}

func (s *Store) ClearPrompts(ctx context.Context, account int64) error {
	_, err := s.write.ExecContext(ctx, `DELETE FROM prompt_history WHERE account_id=? AND pinned=0`, account)
	return err
}
