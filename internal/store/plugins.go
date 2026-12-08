package store

import (
	"context"
	"io/fs"
)

func (s *Store) MigratePlugin(ctx context.Context, plugin string, source fs.FS) error {
	tx, err := s.write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := applyMigrations(ctx, tx, plugin, source, "*.sql"); err != nil {
		return err
	}
	return tx.Commit()
}
