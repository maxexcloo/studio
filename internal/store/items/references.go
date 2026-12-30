package items

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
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
	err = s.db.WriteDB.QueryRowContext(ctx, `INSERT INTO reference_assets(account_id,media_id,created_at)
		SELECT ?1,id,?3 FROM media WHERE account_id=?1 AND id=?2 AND deleted_at IS NULL AND kind='image'
		ON CONFLICT(account_id,media_id) DO UPDATE SET created_at=reference_assets.created_at
		RETURNING media_id`, account, id, time.Now().UnixMilli()).Scan(&saved)
	if err != nil {
		return Media{}, err
	}
	return s.Media(ctx, account, saved)
}

// AddReferences is AddReference for several of an account's images in one write, leaving out the
// rest. It gives those saved, by ID.
func (s *Store) AddReferences(ctx context.Context, account int64, ids []int64) (map[int64]Media, error) {
	items, err := s.MediaByID(ctx, account, ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.WriteDB.QueryContext(ctx, `INSERT INTO reference_assets(account_id,media_id,created_at)
		SELECT ?1,id,?3 FROM media WHERE account_id=?1 AND id IN (SELECT value FROM json_each(?2)) AND deleted_at IS NULL AND kind='image'
		ON CONFLICT(account_id,media_id) DO UPDATE SET created_at=reference_assets.created_at
		RETURNING media_id`, account, database.JSONIDs(ids), time.Now().UnixMilli())
	if err != nil {
		return nil, err
	}
	saved, err := database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
	out := make(map[int64]Media, len(saved))
	for _, id := range saved {
		if item, ok := items[id]; ok {
			out[id] = item
		}
	}
	return out, err
}
