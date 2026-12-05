package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
)

func (s *Store) MigratePlugin(ctx context.Context, plugin string, source fs.FS) error {
	files, err := fs.Glob(source, "*.sql")
	if err != nil {
		return err
	}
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
	if version > len(files) {
		return fmt.Errorf("plugin %s schema version %d is newer than this Studio binary", plugin, version)
	}
	for _, name := range files[version:] {
		query, err := fs.ReadFile(source, name)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, string(query)); err != nil {
			return fmt.Errorf("plugin %s migration %s: %w", plugin, name, err)
		}
	}
	if version != len(files) {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO plugin_migrations VALUES (?, ?)
			ON CONFLICT (plugin) DO UPDATE SET version = excluded.version`, plugin, len(files)); err != nil {
			return err
		}
	}
	return tx.Commit()
}
