// Package librarytest holds what the tests of Library's parts share. It imports none but migrations, so
// each part's own tests may use it.
package librarytest

import (
	"context"

	"github.com/maxexcloo/studio/internal/library/migrations"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Store opens a store with Library's tables, without the templates and models a new Studio starts with.
var Store = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	return db.MigratePlugin(ctx, "library", migrations.Files)
})
