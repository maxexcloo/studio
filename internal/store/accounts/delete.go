package accounts

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/store/database"
)

// DeleteAccount closes an account for good, signing it out, and marks everything it holds for erasing.
func (s *Store) DeleteAccount(ctx context.Context, actor, account int64) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if account == actor {
			return ErrAccountConflict
		}
		var subject string
		if err := tx.QueryRowContext(ctx, `UPDATE accounts SET deleted=1,disabled=1,group_id=NULL
			WHERE id=? AND deleted=0 RETURNING subject`, account).Scan(&subject); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE account_id=?", account); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO deleted_accounts VALUES (?,?)
			ON CONFLICT(subject_hash) DO UPDATE SET account_id=excluded.account_id`, TokenHash(subject), account)
		return err
	})
}

// ErasingAccounts are the deleted accounts not wholly erased yet. One removed before Studio erased
// accounts is never among them.
func (s *Store) ErasingAccounts(ctx context.Context) ([]int64, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT account_id FROM deleted_accounts WHERE account_id IS NOT NULL ORDER BY account_id")
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

// Erasing refuses an account DeleteAccount hasn't marked.
func Erasing(ctx context.Context, tx *sql.Tx, account int64) error {
	return tx.QueryRowContext(ctx, "SELECT account_id FROM deleted_accounts WHERE account_id=?", account).Scan(&account)
}
