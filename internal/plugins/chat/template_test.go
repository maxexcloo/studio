package chat

import (
	"context"
	"io/fs"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// newChatStore is a store with Chat's and the Library's tables.
var newChatStore = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	if err := library.Migrate(ctx, db); err != nil {
		return err
	}
	migrations, _ := fs.Sub(embedded, "migrations")
	return db.MigratePlugin(ctx, "chat", migrations)
})
