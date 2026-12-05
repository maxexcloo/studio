package store

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
)

func (s *Store) MigratePlugin(ctx context.Context, plugin string, source fs.FS) error {
	tx, err := s.write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	err = tx.QueryRowContext(ctx, "SELECT version FROM plugin_migrations WHERE plugin = ?", plugin).Scan(&version)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err := applyMigrations(ctx, tx, plugin, source, "*.sql", version); err != nil {
		return err
	}
	return tx.Commit()
}
