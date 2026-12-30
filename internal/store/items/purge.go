package items

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// PurgedMedia is a purged item and the file it used.
type PurgedMedia struct {
	ID   int64
	Path string
}

// PurgeGalleryBatch deletes up to limit of an account's items, a removed account's included,
// recording their files as garbage for the caller or the reaper to remove.
func (s *Store) PurgeGalleryBatch(ctx context.Context, actor, account int64, limit int) ([]PurgedMedia, error) {
	var out []PurgedMedia
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", account).Scan(&account); err != nil {
			return err
		}
		var err error
		out, err = Purge(ctx, tx, account, limit)
		return err
	})
	return out, err
}

// Purge is PurgeGalleryBatch within tx. It asks nothing of who is asking, so its caller must first have
// checked for an administrator (accounts.RequireAdmin) or an account marked for erasing (accounts.Erasing).
func Purge(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]PurgedMedia, error) {
	rows, err := tx.QueryContext(ctx, `DELETE FROM media WHERE id IN (SELECT id FROM media WHERE account_id=? LIMIT ?)
		RETURNING id,path`, account, limit)
	if err != nil {
		return nil, err
	}
	out, err := database.Collect(rows, func(rows *sql.Rows) (PurgedMedia, error) {
		var m PurgedMedia
		return m, rows.Scan(&m.ID, &m.Path)
	})
	if err != nil {
		return nil, err
	}
	for _, m := range out {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", m.Path); err != nil {
			return nil, err
		}
	}
	return out, nil
}
