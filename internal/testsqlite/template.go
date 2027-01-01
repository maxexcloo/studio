package testsqlite

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/database"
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
	bytes := templateBytes(baseBytes, migrate)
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

// OpenOwned returns a fresh store and the ID of its owner, an administrator.
func OpenOwned(t testing.TB) (*store.Store, int64) {
	t.Helper()
	db := OpenStore(t)
	owner, err := db.Accounts.SignIn(t.Context(), "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, owner.ID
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

// Layer is one step of a database's template: what Migrate adds to the layers under it, made once for its Key.
type Layer struct {
	Key     string
	Migrate func(context.Context, *store.Store) error
}

// OpenLayered opens a store at path, copying a cached template of the layers when path does not exist
// yet. Templates that begin with the same layers share them, so each is migrated once.
func OpenLayered(ctx context.Context, path string, layers ...Layer) (*store.Store, error) {
	if _, err := os.Stat(path); err == nil {
		return store.Open(ctx, path)
	}
	bytes, key := baseBytes, ""
	for _, layer := range layers {
		key += "/" + layer.Key
		load, ok := keyed.Load(key)
		if !ok {
			load, _ = keyed.LoadOrStore(key, templateBytes(bytes, layer.Migrate))
		}
		bytes = load.(func() ([]byte, error))
	}
	return openFrom(ctx, path, bytes)
}

func templateBytes(under func() ([]byte, error), migrate func(context.Context, *store.Store) error) func() ([]byte, error) {
	if migrate == nil {
		return under
	}
	return sync.OnceValues(func() ([]byte, error) {
		dir, err := os.MkdirTemp("", "studio-template")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(dir)
		path := filepath.Join(dir, "studio.sqlite")
		// Start from what is already migrated so each template adds only its own.
		db, err := openFrom(context.Background(), path, under)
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

// MigrationsBefore is a migration set's steps, history included, before the named one, or all of them when
// before is empty.
func MigrationsBefore(t testing.TB, source fs.FS, before string) fs.FS {
	t.Helper()
	set, err := migrationsBefore(source, before)
	if err != nil {
		t.Fatal(err)
	}
	return set
}

func migrationsBefore(source fs.FS, before string) (fs.FS, error) {
	steps, err := database.Migrations(source)
	if err != nil {
		return nil, err
	}
	set := fstest.MapFS{}
	for _, step := range steps {
		if before == "" || step.Name < before {
			set[step.Name] = &fstest.MapFile{Data: []byte(step.SQL)}
		}
	}
	return set, nil
}

// replayed holds, by the migration it stops before, a database DatabaseBefore replayed the history into.
var replayed sync.Map // map[string]func() ([]byte, error)

func bytesBefore(before string) ([]byte, error) {
	load, _ := replayed.LoadOrStore(before, sync.OnceValues(func() ([]byte, error) {
		dir, err := os.MkdirTemp("", "studio-template")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(dir)
		set, err := migrationsBefore(store.Schema, before)
		if err != nil {
			return nil, err
		}
		path := filepath.Join(dir, "studio.sqlite")
		db, err := database.Open(context.Background(), path, "sqlite", set)
		if err != nil {
			return nil, err
		}
		db.Close()
		return os.ReadFile(path)
	}))
	return load.(func() ([]byte, error))()
}

// DatabaseBefore makes a database holding statements and migrated only up to Studio's own migration
// named before, and returns its path. The history is replayed once for each such migration and copied after.
func DatabaseBefore(t testing.TB, before string, statements ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "studio.sqlite")
	data, err := bytesBefore(before)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	db, err := database.Open(t.Context(), path, "sqlite", MigrationsBefore(t, store.Schema, before))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range statements {
		if _, err := db.WriteDB.ExecContext(t.Context(), statement); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

// Plan is how SQLite would run query, one step after another.
func Plan(t testing.TB, s *store.Store, query string, args ...any) string {
	t.Helper()
	rows, err := s.ReadDB.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatal(err)
	}
	steps, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var id, parent, unused int
		var step string
		err := rows.Scan(&id, &parent, &unused, &step)
		return step, err
	})
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(steps, "; ")
}

// CutShort has each of db's reads from here on whose query holds text fail after its first row, as a
// fault on disk would.
func CutShort(t testing.TB, db *store.Store, text string) {
	t.Helper()
	AfterFirstRow(t, db, text, func() error { return ErrCut })
}

// AfterFirstRow has each of db's reads from here on whose query holds text call then once it has its
// first row, so a test can put a change just after what was read. An error from it ends the read, but one of
// one row (QueryRow) has ended already. A prepared read and one inside a write are untouched, so the test
// fails if none was reached.
func AfterFirstRow(t testing.TB, db *store.Store, text string, then func() error) {
	t.Helper()
	var id int
	var name, path string
	if err := db.ReadDB.QueryRowContext(t.Context(), "PRAGMA database_list").Scan(&id, &name, &path); err != nil {
		t.Fatal(err)
	}
	var reached atomic.Int32
	whole, cut := db.ReadDB, sql.OpenDB(cutting{path, text, then, &reached})
	db.ReadDB = cut
	t.Cleanup(func() {
		db.ReadDB = whole
		cut.Close()
		if reached.Load() == 0 {
			t.Errorf("no read holding %q was reached", text)
		}
	})
}

// OneReader leaves db one connection to read with, so a read that takes a second inside its
// transaction waits for itself.
func OneReader(t testing.TB, db *store.Store) {
	t.Helper()
	db.ReadDB.SetMaxOpenConns(1)
}
