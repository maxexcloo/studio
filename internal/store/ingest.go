package store

import (
	"context"
	"database/sql"
	"errors"
)

func (s *Store) IngestMedia(ctx context.Context, key string, m *Media) (bool, error) {
	var created bool
	err := s.Write(ctx, func(tx *sql.Tx) error {
		existing, err := scanMedia(tx.QueryRowContext(ctx, "SELECT "+mediaColumns+` FROM media WHERE account_id=? AND id=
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
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_ingests VALUES (?,?)", key, m.ID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path=?", m.Path)
		created = err == nil
		return err
	})
	return created, err
}
