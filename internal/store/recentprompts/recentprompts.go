// Package recentprompts holds the prompts and negative prompts an account used lately, which the composer offers
// again: finding, liking and forgetting them. A trigger adds each as its job is saved,
// for an account that keeps them.
package recentprompts

import (
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
)

// Store is what the database holds of the prompts used lately.
type Store struct{ db *database.DB }

// New is the prompts of db.
func New(db *database.DB) *Store { return &Store{db} }

type PromptRecord struct {
	ID int64 `json:"id"`
	// Field is the prompt ("prompt") or the negative prompt ("negative").
	Field  string `json:"field"`
	Prompt string `json:"prompt"`
	Model  string `json:"model"`
	// Kind is the kind of work whose Recent holds it: image, video or audio.
	Kind      string `json:"kind"`
	UpdatedAt int64  `json:"updatedAt"`
	Pinned    bool   `json:"pinned"`
	Uses      int    `json:"uses"`
}

const promptColumns = "id,field,prompt,model,kind,updated_at,pinned,uses"

func scanPrompt(row interface{ Scan(...any) error }) (PromptRecord, error) {
	var r PromptRecord
	err := row.Scan(&r.ID, &r.Field, &r.Prompt, &r.Model, &r.Kind, &r.UpdatedAt, &r.Pinned, &r.Uses)
	return r, err
}

// Recent are the latest of a field and kind that hold q, the liked first.
func (s *Store) Recent(ctx context.Context, account int64, field, kind, q string) ([]PromptRecord, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT `+promptColumns+` FROM prompt_history
		WHERE account_id=? AND field=? AND kind=? AND instr(lower(prompt),lower(?))>0 ORDER BY pinned DESC,updated_at DESC,id DESC LIMIT 100`, account, field, kind, q)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (PromptRecord, error) { return scanPrompt(rows) })
}

// RecordedPrompt reads the history row a submitted job's prompt left, if the account keeps one.
func (s *Store) RecordedPrompt(ctx context.Context, account int64, kind, prompt string) (PromptRecord, error) {
	return scanPrompt(s.db.ReadDB.QueryRowContext(ctx, `SELECT `+promptColumns+` FROM prompt_history
		WHERE account_id=? AND field='prompt' AND kind=? AND lower(trim(prompt))=lower(trim(?))`, account, kind, prompt))
}

// LikePrompt likes a prompt in a kind's Recent, recording it first if no run of that kind has used it yet.
func (s *Store) LikePrompt(ctx context.Context, account int64, field, kind, prompt string) (PromptRecord, error) {
	return scanPrompt(s.db.WriteDB.QueryRowContext(ctx, `INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned)
		VALUES(?,?,trim(?),'',?,?,1) ON CONFLICT(account_id,field,kind,lower(trim(prompt))) DO UPDATE SET pinned=1
		RETURNING `+promptColumns, account, field, prompt, kind, time.Now().UnixMilli()))
}

func (s *Store) PinPrompt(ctx context.Context, account, id int64, pinned bool) (PromptRecord, error) {
	return scanPrompt(s.db.WriteDB.QueryRowContext(ctx, `UPDATE prompt_history SET pinned=? WHERE account_id=? AND id=?
		RETURNING `+promptColumns, pinned, account, id))
}

func (s *Store) ForgetPrompt(ctx context.Context, account, id int64) error {
	return s.db.WriteDB.QueryRowContext(ctx, `DELETE FROM prompt_history WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}

func (s *Store) ClearPrompts(ctx context.Context, account int64, field, kind string) error {
	_, err := s.db.WriteDB.ExecContext(ctx, `DELETE FROM prompt_history WHERE account_id=? AND field=? AND kind=? AND pinned=0`, account, field, kind)
	return err
}
