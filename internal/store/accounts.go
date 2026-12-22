package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"time"
)

type Account struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	Role      string  `json:"role"`
	GroupID   *string `json:"groupId"`
	GroupName *string `json:"groupName"`
	Local     bool    `json:"-"`
	Access    Access  `json:"access"`
}

func (s *Store) Account(ctx context.Context, subject, name string) (Account, error) {
	return s.SignIn(ctx, subject, name, false)
}

const maxSessionsPerAccount = 50

// SaveSession starts a session, keeping the browser's user agent to name the device by.
func (s *Store) SaveSession(ctx context.Context, account int64, hash, userAgent string, expires time.Time) error {
	tx, err := s.write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE expires_at <= ?", time.Now().Unix()); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO sessions(token_hash,account_id,expires_at,public_id,created_at,user_agent) VALUES (?,?,?,?,?,?)", hash, account, expires.Unix(), rand.Text(), time.Now().UnixMilli(), userAgent); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE account_id = ? AND token_hash NOT IN (
		SELECT token_hash FROM sessions WHERE account_id = ? ORDER BY expires_at DESC, created_at DESC, token_hash DESC LIMIT ?
	)`, account, account, maxSessionsPerAccount); err != nil {
		return err
	}
	return tx.Commit()
}

// Session is a live session's account and when the session ends.
func (s *Store) Session(ctx context.Context, hash string) (Account, time.Time, error) {
	var expires int64
	a, err := scanAccount(withExtra{s.read.QueryRowContext(ctx, "SELECT "+accountFields+`,s.expires_at
		FROM sessions s JOIN accounts a ON a.id=s.account_id LEFT JOIN account_groups g ON g.id=a.group_id
		WHERE s.token_hash=? AND s.expires_at>? AND `+enabledAccount, hash, time.Now().Unix()), []any{&expires}})
	return a, time.Unix(expires, 0), err
}

// withExtra scans a row's trailing columns into extra.
type withExtra struct {
	row   scanner
	extra []any
}

func (w withExtra) Scan(dest ...any) error { return w.row.Scan(append(dest, w.extra...)...) }

// RenewSession moves a session's end to expires.
func (s *Store) RenewSession(ctx context.Context, hash string, expires time.Time) error {
	_, err := s.write.ExecContext(ctx, "UPDATE sessions SET expires_at=? WHERE token_hash=?", expires.Unix(), hash)
	return err
}

func (s *Store) DeleteSession(ctx context.Context, hash string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", hash)
	return err
}

// TokenHash is what Studio stores of a share or session token, which it looks them up by.
func TokenHash(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}
