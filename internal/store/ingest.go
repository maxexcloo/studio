package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

func (s *Store) IngestMedia(ctx context.Context, key string, m *Media) (bool, error) {
	var created bool
	err := s.Write(ctx, func(tx *sql.Tx) error {
		existing, err := scanMedia(tx.QueryRowContext(ctx, "SELECT "+mediaColumns+` FROM media WHERE account_id=? AND deleted_at IS NULL AND id=
			(SELECT media_id FROM media_ingests WHERE source_key=?)`, m.AccountID, key))
		if err == nil {
			*m = existing
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err := insertMedia(ctx, tx, m); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO media_ingests(source_key,media_id) VALUES (?,?)
			ON CONFLICT(source_key) DO UPDATE SET media_id=excluded.media_id`, key, m.ID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path=?", m.Path)
		created = err == nil
		return err
	})
	return created, err
}

// IngestedMedia maps each source key an account has media from to that item, left out once deleted.
func (s *Store) IngestedMedia(ctx context.Context, account int64, keys []string) (map[string]int64, error) {
	found := map[string]int64{}
	if len(keys) == 0 {
		return found, nil
	}
	encoded, err := json.Marshal(keys)
	if err != nil {
		return nil, err
	}
	err = s.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT i.source_key, m.id FROM media_ingests i JOIN media m ON m.id=i.media_id
			WHERE m.account_id=? AND m.deleted_at IS NULL AND i.source_key IN (SELECT value FROM json_each(?))`, account, string(encoded))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			var id int64
			if err := rows.Scan(&key, &id); err != nil {
				return err
			}
			found[key] = id
		}
		return rows.Err()
	})
	return found, err
}
