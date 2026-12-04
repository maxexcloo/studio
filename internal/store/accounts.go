package store

import (
	"context"
	"time"
)

type Account struct {
	ID      int64   `json:"id"`
	Name    string  `json:"name"`
	Role    string  `json:"role"`
	GroupID *string `json:"groupId"`
	Local   bool    `json:"-"`
	Access  Access  `json:"access"`
}

func (s *Store) Account(ctx context.Context, subject, name string) (Account, error) {
	return s.SignIn(ctx, subject, name, false)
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
	return scanAccount(s.read.QueryRowContext(ctx, "SELECT "+accountFields+`
		FROM sessions s JOIN accounts a ON a.id=s.account_id LEFT JOIN account_groups g ON g.id=a.group_id
		WHERE s.token_hash=? AND s.expires_at>? AND `+enabledAccount, hash, time.Now().Unix()))
}

func (s *Store) DeleteSession(ctx context.Context, hash string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", hash)
	return err
}
