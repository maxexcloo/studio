package store

import (
	"context"
	"database/sql"
)

func (s *Store) RecordPendingBlobs(ctx context.Context, items []Media) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		for _, m := range items {
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", m.Path); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) PendingBlobs(ctx context.Context, after string) ([]string, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT path FROM media_garbage WHERE path > ? ORDER BY path LIMIT 100", after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	paths := []string{}
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}

func (s *Store) ClearPendingBlob(ctx context.Context, path string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM media_garbage WHERE path = ?", path)
	return err
}
