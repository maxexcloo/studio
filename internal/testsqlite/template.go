package testsqlite

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

var (
	baseBytes = sync.OnceValues(func() ([]byte, error) {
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
		db.Close()
		return os.ReadFile(path)
	})
	keyed sync.Map // map[string]func() ([]byte, error)
)

// Template migrates one database once and returns an opener that copies its bytes into each test's
// temporary directory instead of replaying every migration per test.
func Template(migrate func(context.Context, *store.Store) error) func(testing.TB) *store.Store {
	bytes := templateBytes(migrate)
	return func(t testing.TB) *store.Store {
		t.Helper()
		db, err := openFrom(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"), bytes)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(db.Close)
		return db
	}
}

// OpenStore returns a fresh store in t.TempDir copied from a pre-migrated base template.
func OpenStore(t testing.TB) *store.Store {
	t.Helper()
	return OpenStoreAt(t, filepath.Join(t.TempDir(), "studio.sqlite"))
}

// OpenStoreAt opens a store at path, copying the pre-migrated base template when path does not
// exist yet, and registers db.Close with t.Cleanup.
func OpenStoreAt(t testing.TB, path string) *store.Store {
	t.Helper()
	db, err := OpenAt(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

// OpenAt opens a store at path, copying the pre-migrated base template when path does not exist yet.
func OpenAt(ctx context.Context, path string) (*store.Store, error) {
	return openFrom(ctx, path, baseBytes)
}

// OpenKeyed opens a store at path, copying a cached template keyed by key (migrated once with
// migrate) when path does not exist yet.
func OpenKeyed(ctx context.Context, path, key string, migrate func(context.Context, *store.Store) error) (*store.Store, error) {
	if _, err := os.Stat(path); err == nil {
		return store.Open(ctx, path)
	}
	load, ok := keyed.Load(key)
	if !ok {
		load, _ = keyed.LoadOrStore(key, templateBytes(migrate))
	}
	return openFrom(ctx, path, load.(func() ([]byte, error)))
}

func templateBytes(migrate func(context.Context, *store.Store) error) func() ([]byte, error) {
	if migrate == nil {
		return baseBytes
	}
	return sync.OnceValues(func() ([]byte, error) {
		dir, err := os.MkdirTemp("", "studio-template")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(dir)
		path := filepath.Join(dir, "studio.sqlite")
		// Start from the already-migrated base store so each plugin template skips core migrations.
		db, err := openFrom(context.Background(), path, baseBytes)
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
}

func openFrom(ctx context.Context, path string, bytes func() ([]byte, error)) (*store.Store, error) {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		data, err := bytes()
		if err != nil {
			return nil, err
		}
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return nil, err
		}
	}
	return store.Open(ctx, path)
}

// MigrationsBefore is a migration set's steps, history included, before the named one.
func MigrationsBefore(t testing.TB, source fs.FS, before string) fs.FS {
	t.Helper()
	steps, err := store.Migrations(source)
	if err != nil {
		t.Fatal(err)
	}
	set := fstest.MapFS{}
	for _, step := range steps {
		if step.Name < before {
			set[step.Name] = &fstest.MapFile{Data: []byte(step.SQL)}
		}
	}
	return set
}
