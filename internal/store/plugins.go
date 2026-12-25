package store

import (
	"context"
	"database/sql"
	"io/fs"
)

func (s *Store) MigratePlugin(ctx context.Context, plugin string, source fs.FS) error {
	return s.MigratePlugins(ctx, []PluginMigrations{{Plugin: plugin, Source: source}})
}

// PluginMigrations pairs a plugin's scope with its embedded SQL files.
type PluginMigrations struct {
	Plugin string
	Source fs.FS
}

// MigratePlugins applies each plugin's migrations in one transaction and checks foreign keys once.
func (s *Store) MigratePlugins(ctx context.Context, sets []PluginMigrations) error {
	if len(sets) == 0 {
		return nil
	}
	return s.migrating(ctx, func(tx *sql.Tx) error {
		for _, set := range sets {
			if err := applyMigrations(ctx, tx, set.Plugin, set.Source, "*.sql"); err != nil {
				return err
			}
		}
		return nil
	})
}
