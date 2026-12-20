package chat

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

// templateStore migrates a store once and gives each test a copy of it, since migrating from
// nothing costs more than the rest of most tests, many times over under the race detector.
func templateStore(migrate func(context.Context, *store.Store) error) func(*testing.T) *store.Store {
	template := sync.OnceValues(func() ([]byte, error) {
		dir, err := os.MkdirTemp("", "studio-template")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(dir)
		path := filepath.Join(dir, "studio.sqlite")
		db, err := store.Open(context.Background(), path)
		if err != nil {
			return nil, err
		}
		err = migrate(context.Background(), db)
		db.Close()
		if err != nil {
			return nil, err
		}
		return os.ReadFile(path)
	})
	return func(t *testing.T) *store.Store {
		t.Helper()
		data, err := template()
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "studio.sqlite")
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
		db, err := store.Open(t.Context(), path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(db.Close)
		return db
	}
}

// newChatStore is a store with Chat's tables.
var newChatStore = templateStore(func(ctx context.Context, db *store.Store) error {
	migrations, _ := fs.Sub(embedded, "migrations")
	return db.MigratePlugin(ctx, "chat", migrations)
})
