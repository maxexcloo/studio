package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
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
func (s *Store) SaveSession(ctx context.Context, account int64, hash, userAgent string) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO sessions(token_hash,account_id,used_at,public_id,created_at,user_agent) VALUES (?,?,?,?,?,?)", hash, account, time.Now().Unix(), rand.Text(), time.Now().UnixMilli(), userAgent); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE account_id = ? AND token_hash NOT IN (
		SELECT token_hash FROM sessions WHERE account_id = ? ORDER BY used_at DESC, created_at DESC, token_hash DESC LIMIT ?
	)`, account, account, maxSessionsPerAccount)
		return err
	})
}

// Session is a session's account and when the session was last used.
func (s *Store) Session(ctx context.Context, hash string) (Account, time.Time, error) {
	var used int64
	read, err := s.Prepared(ctx, "SELECT "+accountFields+`,s.used_at
		FROM sessions s JOIN accounts a ON a.id=s.account_id LEFT JOIN account_groups g ON g.id=a.group_id
		WHERE s.token_hash=? AND `+enabledAccount)
	if err != nil {
		return Account{}, time.Time{}, err
	}
	a, err := scanAccount(withExtra{read.QueryRowContext(ctx, hash), []any{&used}})
	return a, time.Unix(used, 0), err
}

// withExtra scans a row's trailing columns into extra.
type withExtra struct {
	row   database.Scanner
	extra []any
}

func (w withExtra) Scan(dest ...any) error { return w.row.Scan(append(dest, w.extra...)...) }

// TouchSession notes that a session was used now.
func (s *Store) TouchSession(ctx context.Context, hash string) error {
	_, err := s.WriteDB.ExecContext(ctx, "UPDATE sessions SET used_at=? WHERE token_hash=?", time.Now().Unix(), hash)
	return err
}

func (s *Store) DeleteSession(ctx context.Context, hash string) error {
	defer s.Wrote()
	_, err := s.WriteDB.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", hash)
	return err
}

// TokenHash is what Studio stores of a share or session token, which it looks them up by.
func TokenHash(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}
