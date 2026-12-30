package items

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/store/database"
)

func (s *Store) RecordPendingBlobs(ctx context.Context, items []Media) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for _, m := range items {
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", m.Path); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) PendingBlobs(ctx context.Context, after string) ([]string, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT path FROM media_garbage WHERE path > ? ORDER BY path LIMIT 100", after)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var path string
		err := rows.Scan(&path)
		return path, err
	})
}

func (s *Store) ClearPendingBlob(ctx context.Context, path string) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "DELETE FROM media_garbage WHERE path = ?", path)
	return err
}
