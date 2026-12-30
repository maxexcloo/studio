package accounts

import (
	"context"
	"database/sql"
	"errors"
)

// PasswordAccount is the enabled account signing in as identity, with its password hash, empty
// while it has none.
func (s *Store) PasswordAccount(ctx context.Context, identity string) (Account, string, error) {
	var hash sql.NullString
	var a Account
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT a.id,a.password_hash FROM accounts a LEFT JOIN account_groups g ON g.id=a.group_id WHERE a.subject=? AND "+enabledAccount,
			identity).Scan(&a.ID, &hash); err != nil {
			return err
		}
		var err error
		a, err = FetchAccount(ctx, tx, a.ID)
		return err
	})
	return a, hash.String, err
}

// PasswordHash is an account's password hash, empty while it has none.
func (s *Store) PasswordHash(ctx context.Context, account int64) (string, error) {
	var hash sql.NullString
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT password_hash FROM accounts WHERE id=?", account).Scan(&hash)
	return hash.String, err
}

// SetPassword keeps an account's password hash: the account's own change, or an administrator's.
func (s *Store) SetPassword(ctx context.Context, actor, account int64, hash string) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if actor != account {
			if err := RequireAdmin(ctx, tx, actor); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET password_hash=? WHERE id=? AND deleted=0", hash, account)
		return err
	})
}

// ErrUsernameTaken is a username another account signs in with.
var ErrUsernameTaken = errors.New("That username is taken")

// RenameSignIn changes the identity a password account signs in as, and its name with it.
func (s *Store) RenameSignIn(ctx context.Context, account int64, identity, name string) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM accounts WHERE subject=? AND id<>?)", identity, account).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return ErrUsernameTaken
		}
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET subject=?,name=? WHERE id=? AND deleted=0", identity, name, account)
		return err
	})
}

// ErrSetUp is a set-up attempted once Studio has an administrator.
var ErrSetUp = errors.New("Studio already has an administrator")

// NeedsSetUp reports whether local sign-in still needs its first administrator.
func (s *Store) NeedsSetUp(ctx context.Context) (bool, error) {
	var exists bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE role='administrator'
		AND disabled=0 AND deleted=0 AND password_hash IS NOT NULL)`).Scan(&exists)
	return !exists, err
}

// SetUp makes the first administrator of local sign-in, once.
func (s *Store) SetUp(ctx context.Context, identity, name, hash string) (Account, error) {
	var a Account
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE role='administrator'
			AND disabled=0 AND deleted=0 AND password_hash IS NOT NULL)`).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return ErrSetUp
		}
		var id int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO accounts(subject,name,role,password_hash) VALUES (?,?,'administrator',?)
			RETURNING id`, identity, name, hash).Scan(&id); err != nil {
			return err
		}
		var err error
		a, err = FetchAccount(ctx, tx, id)
		return err
	})
	return a, err
}
