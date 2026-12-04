package store

import (
	"context"
	"time"
)

type Account struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func (s *Store) Account(ctx context.Context, subject, name string) (Account, error) {
	var a Account
	err := s.write.QueryRowContext(ctx, `
		INSERT INTO accounts (subject, name) VALUES (?, ?)
		ON CONFLICT (subject) DO UPDATE SET name = excluded.name
		RETURNING id, name`, subject, name).Scan(&a.ID, &a.Name)
	return a, err
}

func (s *Store) SaveSession(ctx context.Context, account int64, hash string, expires time.Time) error {
	tx, err := s.write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE expires_at <= ?", time.Now().Unix()); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO sessions VALUES (?, ?, ?)", hash, account, expires.Unix()); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Session(ctx context.Context, hash string) (Account, error) {
	var a Account
	err := s.read.QueryRowContext(ctx, `
		SELECT a.id, a.name FROM sessions s JOIN accounts a ON a.id = s.account_id
		WHERE s.token_hash = ? AND s.expires_at > ?`, hash, time.Now().Unix()).Scan(&a.ID, &a.Name)
	return a, err
}

func (s *Store) DeleteSession(ctx context.Context, hash string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", hash)
	return err
}
