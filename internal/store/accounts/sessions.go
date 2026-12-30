package accounts

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
)

const maxSessionsPerAccount = 50

// SaveSession starts a session, keeping the browser's user agent to name the device by.
func (s *Store) SaveSession(ctx context.Context, account int64, hash, userAgent string) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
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
	read, err := s.db.Prepared(ctx, "SELECT "+accountFields+`,s.used_at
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
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE sessions SET used_at=? WHERE token_hash=?", time.Now().Unix(), hash)
	return err
}

func (s *Store) DeleteSession(ctx context.Context, hash string) error {
	defer s.db.Wrote()
	_, err := s.db.WriteDB.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", hash)
	return err
}

// TokenHash is what Studio stores of a share or session token, which it looks them up by.
func TokenHash(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

type SessionDevice struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"createdAt"`
	UsedAt    int64  `json:"usedAt"`
	UserAgent string `json:"userAgent"`
	Current   bool   `json:"current"`
}

func (s *Store) SessionDevices(ctx context.Context, account int64, current string) ([]SessionDevice, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT public_id,created_at,used_at,user_agent,token_hash=? FROM sessions
		WHERE account_id=? ORDER BY created_at DESC,public_id`, current, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (SessionDevice, error) {
		var d SessionDevice
		err := rows.Scan(&d.ID, &d.CreatedAt, &d.UsedAt, &d.UserAgent, &d.Current)
		return d, err
	})
}

func (s *Store) RevokeSessionDevice(ctx context.Context, account int64, id string) (string, error) {
	defer s.db.Wrote()
	var hash string
	err := s.db.WriteDB.QueryRowContext(ctx, `DELETE FROM sessions WHERE account_id=? AND public_id=? RETURNING token_hash`, account, id).Scan(&hash)
	return hash, err
}

// RevokeOtherSessions ends every session of the account except the one whose token hashes to
// current, returning each ended session's public ID and token hash.
func (s *Store) RevokeOtherSessions(ctx context.Context, account int64, current string) (map[string]string, error) {
	defer s.db.Wrote()
	rows, err := s.db.WriteDB.QueryContext(ctx, `DELETE FROM sessions WHERE account_id=? AND token_hash<>? RETURNING public_id,token_hash`, account, current)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ended := map[string]string{}
	for rows.Next() {
		var id, hash string
		if err := rows.Scan(&id, &hash); err != nil {
			return nil, err
		}
		ended[id] = hash
	}
	return ended, rows.Err()
}
