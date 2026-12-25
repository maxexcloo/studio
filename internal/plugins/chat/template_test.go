package chat

import (
	"context"
	"io/fs"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// newChatStore is a store with Chat's tables.
var newChatStore = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	migrations, _ := fs.Sub(embedded, "migrations")
	return db.MigratePlugin(ctx, "chat", migrations)
})
