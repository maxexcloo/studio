package store

import (
	"context"
	"errors"
	"time"
)

var ErrNotImage = errors.New("choose an image as a reference")

// AddReference keeps one of the account's images as a reference asset.
func (s *Store) AddReference(ctx context.Context, account, id int64) (Media, error) {
	item, err := s.Media(ctx, account, id)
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
