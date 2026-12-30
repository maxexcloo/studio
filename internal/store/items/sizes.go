package items

import (
	"context"
	"database/sql"
)

// UnmeasuredMedia lists media stored before Studio recorded sizes.
func (s *Store) UnmeasuredMedia(ctx context.Context, limit int) ([]Media, error) {
	return s.Rows(ctx, SelectPage+" WHERE bytes IS NULL AND deleted_at IS NULL ORDER BY id LIMIT ?", limit)
}

// UnsizedMedia lists media with an ID above after whose width or height is 0.
func (s *Store) UnsizedMedia(ctx context.Context, after int64, limit int) ([]Media, error) {
	return s.Rows(ctx, SelectPage+" WHERE id > ? AND (width <= 0 OR height <= 0) AND deleted_at IS NULL ORDER BY id LIMIT ?", after, limit)
}

// SetMediaDimensions records each item's width and height.
func (s *Store) SetMediaDimensions(ctx context.Context, sizes map[int64][2]int) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for id, size := range sizes {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET width=?, height=? WHERE id=?", size[0], size[1], id); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) SetMediaSizes(ctx context.Context, sizes map[int64]int64) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for id, size := range sizes {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET bytes=? WHERE id=?", size, id); err != nil {
				return err
			}
		}
		return nil
	})
}
