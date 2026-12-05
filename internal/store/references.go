package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

var ErrNotImage = errors.New("choose an image as a reference")

// AddReference keeps one of the account's images as a reference asset.
func (s *Store) AddReference(ctx context.Context, account, id int64) (Media, error) {
	item, err := s.Media(ctx, account, id)
	if err == nil && item.DeletedAt != nil {
		err = sql.ErrNoRows
	}
	if err != nil {
		return Media{}, err
	}
	if item.Kind != "image" {
		return Media{}, ErrNotImage
	}
	var saved int64
	err = s.write.QueryRowContext(ctx, `INSERT INTO reference_assets(account_id,media_id,created_at)
		SELECT ?1,id,?3 FROM media WHERE account_id=?1 AND id=?2 AND deleted_at IS NULL AND kind='image'
		ON CONFLICT(account_id,media_id) DO UPDATE SET created_at=reference_assets.created_at
		RETURNING media_id`, account, id, time.Now().UnixMilli()).Scan(&saved)
	if err != nil {
		return Media{}, err
	}
	return s.Media(ctx, account, saved)
}

func (s *Store) References(ctx context.Context, account, before int64, limit int) ([]Media, error) {
	return s.galleryRows(ctx, "SELECT "+mediaColumns+` FROM media WHERE id IN (
	  SELECT media_id FROM reference_assets WHERE account_id=? AND media_id<?)
	  AND account_id=? AND deleted_at IS NULL ORDER BY id DESC LIMIT ?`, account, before, account, limit)
}

func (s *Store) Reference(ctx context.Context, account, id int64) (Media, error) {
	return scanMedia(s.read.QueryRowContext(ctx, "SELECT "+mediaColumns+` FROM media WHERE account_id=?1 AND id=?2
	 AND deleted_at IS NULL AND EXISTS(SELECT 1 FROM reference_assets WHERE account_id=?1 AND media_id=?2)`, account, id))
}

func (s *Store) DeleteReference(ctx context.Context, account, id int64) error {
	return s.write.QueryRowContext(ctx, `DELETE FROM reference_assets WHERE account_id=? AND media_id=? RETURNING media_id`, account, id).Scan(&id)
}
