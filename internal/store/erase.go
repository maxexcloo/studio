package store

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/maxexcloo/studio/internal/store/database"
)

// eraseBatch is how many rows one write deletes, so erasing a large account never holds the database long.
const eraseBatch = 500

// DeleteAccount closes an account for good, signing it out, and marks everything it holds for erasing.
func (s *Store) DeleteAccount(ctx context.Context, actor, account int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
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
	rows, err := s.ReadDB.QueryContext(ctx, "SELECT account_id FROM deleted_accounts WHERE account_id IS NOT NULL ORDER BY account_id")
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

// erasing refuses an account DeleteAccount hasn't marked.
func erasing(ctx context.Context, tx *sql.Tx, account int64) error {
	return tx.QueryRowContext(ctx, "SELECT account_id FROM deleted_accounts WHERE account_id=?", account).Scan(&account)
}

// EraseGalleryBatch is PurgeGalleryBatch for an account being erased.
func (s *Store) EraseGalleryBatch(ctx context.Context, account int64, limit int) (out []PurgedMedia, err error) {
	err = s.Write(ctx, func(tx *sql.Tx) error {
		if err := erasing(ctx, tx, account); err != nil {
			return err
		}
		out, err = purgeGallery(ctx, tx, account, limit)
		return err
	})
	return out, err
}

// EraseAccount deletes the account's row and every row that belongs to it, whichever plugin's and
// whether or not that plugin is on, since each table refers to the account it belongs to. What the
// account changed in the Library everyone shares stays, without its name.
func (s *Store) EraseAccount(ctx context.Context, account int64) error {
	type owned struct {
		table, column string
		batched       bool
	}
	var tables []owned
	if err := s.Read(ctx, func(tx *sql.Tx) error {
		// Tables no other refers to go first, so deleting a row rarely has others to take along.
		rows, err := tx.QueryContext(ctx, `SELECT t.name,f."from",t.wr=0 FROM pragma_table_list t, pragma_foreign_key_list(t.name) f
			WHERE t.schema='main' AND t.type='table' AND f."table"='accounts' AND f.on_delete='CASCADE'
			ORDER BY EXISTS (SELECT 1 FROM pragma_table_list o, pragma_foreign_key_list(o.name) r
				WHERE o.schema='main' AND o.type='table' AND r."table"=t.name),t.name`)
		if err != nil {
			return err
		}
		tables, err = database.Collect(rows, func(rows *sql.Rows) (o owned, err error) { return o, rows.Scan(&o.table, &o.column, &o.batched) })
		return err
	}); err != nil {
		return err
	}
	for _, o := range tables {
		// The last write takes what a table without row IDs holds, which is little.
		for more := o.batched; more; {
			if err := s.Write(ctx, func(tx *sql.Tx) error {
				if err := erasing(ctx, tx, account); err != nil {
					return err
				}
				if err := keepGarbage(ctx, tx, account); err != nil {
					return err
				}
				result, err := tx.ExecContext(ctx, fmt.Sprintf(`DELETE FROM %[1]q WHERE rowid IN (SELECT rowid FROM %[1]q WHERE %[2]q=? LIMIT ?)`, o.table, o.column), account, eraseBatch)
				if err != nil {
					return fmt.Errorf("erase %s: %w", o.table, err)
				}
				n, err := result.RowsAffected()
				more = n > 0
				return err
			}); err != nil {
				return err
			}
		}
	}
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := erasing(ctx, tx, account); err != nil {
			return err
		}
		if err := keepGarbage(ctx, tx, account); err != nil {
			return err
		}
		for _, query := range []string{
			"DELETE FROM library_items WHERE owner_id=?",
			"DELETE FROM library_item_versions WHERE owner_id=?",
			"UPDATE library_items SET reviewed_by=NULL WHERE reviewed_by=?",
			"DELETE FROM accounts WHERE id=?",
			// Deleting its items above counted as changes to its gallery.
			"DELETE FROM media_revisions WHERE account_id=?",
			"UPDATE deleted_accounts SET account_id=NULL WHERE account_id=?",
		} {
			if _, err := tx.ExecContext(ctx, query, account); err != nil {
				return err
			}
		}
		return nil
	})
}

// keepGarbage leaves the reaper the files of items a job finished after the gallery went.
func keepGarbage(ctx context.Context, tx *sql.Tx, account int64) error {
	_, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage SELECT path FROM media WHERE account_id=?", account)
	return err
}
