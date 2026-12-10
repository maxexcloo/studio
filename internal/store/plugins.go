package store

import (
	"context"
	"database/sql"
	"io/fs"
)

func (s *Store) MigratePlugin(ctx context.Context, plugin string, source fs.FS) error {
	return s.migrating(ctx, func(tx *sql.Tx) error {
		return applyMigrations(ctx, tx, plugin, source, "*.sql")
	})
}
