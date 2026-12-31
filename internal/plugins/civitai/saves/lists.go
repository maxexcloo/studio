package saves

import (
	"context"
	"database/sql"
	"errors"

	"github.com/maxexcloo/studio/internal/store/database"
)

// What follows is for the sync with a person's Civitai account, each in the caller's transaction.

// Listed is a kind of item one of the account's lists holds.
type Listed struct {
	List       int64
	Kind, Name string
}

// ListedKinds are the kinds of item each of the account's lists holds, in the lists' order.
func ListedKinds(ctx context.Context, tx *sql.Tx, account int64) ([]Listed, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT l.id,i.kind,l.name FROM civitai_lists l JOIN civitai_list_items i ON i.list_id=l.id
		WHERE l.account_id=? ORDER BY l.id,i.kind`, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (l Listed, err error) { return l, rows.Scan(&l.List, &l.Kind, &l.Name) })
}

func ids(rows *sql.Rows, err error) ([]int64, error) {
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

// Lists are the account's lists.
func Lists(ctx context.Context, tx *sql.Tx, account int64) ([]int64, error) {
	return ids(tx.QueryContext(ctx, "SELECT id FROM civitai_lists WHERE account_id=? ORDER BY id", account))
}

// ListItems are a list's items of a kind.
func ListItems(ctx context.Context, tx *sql.Tx, list int64, kind string) ([]int64, error) {
	return ids(tx.QueryContext(ctx, "SELECT id FROM civitai_list_items WHERE list_id=? AND kind=?", list, kind))
}

// ListName is the name of one of the account's own lists.
func ListName(ctx context.Context, tx *sql.Tx, account, list int64) (name string, err error) {
	return name, tx.QueryRowContext(ctx, "SELECT name FROM civitai_lists WHERE id=? AND account_id=?", list, account).Scan(&name)
}

// NamedList is the account's list of a name, or whose name's first runes are that, made when there is none:
// 0 when the account has no room for another.
func NamedList(ctx context.Context, tx *sql.Tx, account int64, name string, runes int) (list int64, err error) {
	err = tx.QueryRowContext(ctx, "SELECT id FROM civitai_lists WHERE account_id=?1 AND (name=?2 OR substr(name,1,?3)=?2)", account, name, runes).Scan(&list)
	if !errors.Is(err, sql.ErrNoRows) {
		return list, err
	}
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_lists WHERE account_id=?", account).Scan(&count); err != nil || count >= MaxLists {
		return 0, err
	}
	return list, tx.QueryRowContext(ctx, "INSERT INTO civitai_lists(account_id,name) VALUES (?,?) RETURNING id", account, name).Scan(&list)
}

// TakeName renames a list, unless another of the account's has that name, which keeps it.
func TakeName(ctx context.Context, tx *sql.Tx, account, list int64, name string) error {
	_, err := tx.ExecContext(ctx, `UPDATE civitai_lists SET name=?1 WHERE id=?2
		AND NOT EXISTS (SELECT 1 FROM civitai_lists WHERE account_id=?3 AND name=?1 AND id<>?2)`, name, list, account)
	return err
}

// ListAll saves items of a kind in a list, the first the newest.
func ListAll(ctx context.Context, tx *sql.Tx, account, list int64, kind string, ids []int64, now int64) error {
	for i, id := range ids {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_bookmarks(account_id,kind,id,saved_at) VALUES (?,?,?,?)",
			account, kind, id, now-int64(i)); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_list_items VALUES (?,?,?,?)", list, account, kind, id); err != nil {
			return err
		}
	}
	return nil
}

// Unlist takes items of a kind out of a list; they stay saved.
func Unlist(ctx context.Context, tx *sql.Tx, list int64, kind string, ids []int64) error {
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_list_items WHERE list_id=? AND kind=? AND id=?", list, kind, id); err != nil {
			return err
		}
	}
	return nil
}

// DeleteEmptyList removes one of the account's lists if nothing is in it.
func DeleteEmptyList(ctx context.Context, tx *sql.Tx, account, list int64) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM civitai_lists WHERE id=?1 AND account_id=?2
		AND NOT EXISTS (SELECT 1 FROM civitai_list_items WHERE list_id=?1)`, list, account)
	return err
}
