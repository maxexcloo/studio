package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var embedded embed.FS

var migrations, _ = fs.Sub(embedded, "migrations")

type Store struct {
	read, write *sql.DB
	path        string
	// copied is whether this start has copied the database before its first migration.
	copied   bool
	shuffles *recent[[]int64]
	// RankBest orders an account's items, given newest first, for the best sort; nil leaves them so.
	RankBest func(ctx context.Context, account int64, ids []int64) ([]int64, error)
	facets   *recent[revised[GalleryFacets]]
	// counting is held by each query counting a facet, so they take at most half the read connections.
	counting chan struct{}
	// models are Studio's for each role (SetModels); nil until set.
	models atomic.Pointer[Models]
	// writes counts the writes that may have changed who is signed in or what they may do.
	writes atomic.Int64
	// names counts rebuilds of library_names, which facets group by.
	names atomic.Int64
	// samples holds how requests ran until KeepSamples writes them.
	samples chan ModelSample
	// statements holds, by its text, each read every request makes, compiled once a connection.
	statements sync.Map
}

// prepared is a read of fixed text that SQLite compiles once for each connection rather than on
// every call. A read whose text varies would grow the store, so it is for the few every request makes.
func (s *Store) prepared(ctx context.Context, query string) (*sql.Stmt, error) {
	if kept, ok := s.statements.Load(query); ok {
		return kept.(*sql.Stmt), nil
	}
	statement, err := s.read.PrepareContext(ctx, query)
	if err != nil {
		return nil, err
	}
	if kept, raced := s.statements.LoadOrStore(query, statement); raced {
		statement.Close()
		return kept.(*sql.Stmt), nil
	}
	return statement, nil
}

// revised is a value computed from an account's media at a media revision.
type revised[V any] struct {
	revision int64
	value    V
}

func Open(ctx context.Context, path string) (*Store, error) {
	return OpenWithDriver(ctx, path, "sqlite")
}

func OpenWithDriver(ctx context.Context, path, driver string) (*Store, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	query := url.Values{"_pragma": {"foreign_keys(ON)", "busy_timeout(5000)", "synchronous(NORMAL)",
		// 16 MB of pages for each connection. Sorts stay in SQLite's own cache and spill from it, as
		// temp_store(MEMORY) made counting a searched gallery's facets a third slower.
		"cache_size(-16000)"}}
	return open(ctx, driver, path, sqliteFileURI(path, query))
}

// sqliteFileURI builds a SQLite file: URI from an absolute Unix, Windows drive, or UNC path.
func sqliteFileURI(path string, query url.Values) string {
	slashed := strings.ReplaceAll(filepath.ToSlash(path), "\\", "/")
	if after, ok := strings.CutPrefix(slashed, "//?/UNC/"); ok {
		slashed = "//" + after
	} else if after, ok := strings.CutPrefix(slashed, "//?/"); ok {
		slashed = after
	}
	u := url.URL{Scheme: "file", RawQuery: query.Encode()}
	if rest, ok := strings.CutPrefix(slashed, "//"); ok {
		if host, sharePath, hasSlash := strings.Cut(rest, "/"); hasSlash && host != "" {
			u.Host = host
			u.Path = "/" + sharePath
			return u.String()
		}
		slashed = "/" + strings.TrimLeft(slashed, "/")
	}
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	u.Path = slashed
	return u.String()
}

func open(ctx context.Context, driver, path, dsn string) (*Store, error) {
	write, err := sql.Open(driver, dsn)
	if err != nil {
		return nil, err
	}
	read, err := sql.Open(driver, dsn+"&_query_only=on")
	if err != nil {
		write.Close()
		return nil, err
	}
	write.SetMaxOpenConns(1)
	read.SetMaxOpenConns(12)
	read.SetMaxIdleConns(12)
	s := &Store{read: read, write: write, path: path, shuffles: newRecent[[]int64](16), facets: newRecent[revised[GalleryFacets]](32),
		samples: make(chan ModelSample, 256), counting: make(chan struct{}, 6)}
	if err := s.migrate(ctx); err != nil {
		s.Close()
		return nil, err
	}
	if err := s.titleUntitled(ctx); err != nil {
		s.Close()
		return nil, err
	}
	// Gathers the statistics the planner needs to look media up by ID rather than walk an account.
	if _, err := s.write.ExecContext(ctx, "PRAGMA optimize=0x10002"); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}

// KeepOptimised refreshes the planner's statistics each day until ctx ends, as Studio may run for
// months after opening gathered them.
func (s *Store) KeepOptimised(ctx context.Context) {
	daily := time.NewTicker(24 * time.Hour)
	defer daily.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-daily.C:
			if err := s.optimise(ctx); err != nil && ctx.Err() == nil {
				slog.Warn("refresh the database's statistics", "error", err)
			}
		}
	}
}

// optimise analyses the tables that have changed enough to need it, reading a sample of each.
func (s *Store) optimise(ctx context.Context) error {
	_, err := s.write.ExecContext(ctx, "PRAGMA optimize")
	return err
}

func (s *Store) Close() {
	s.read.Close()
	s.write.Close()
}

func (s *Store) migrate(ctx context.Context) error {
	if _, err := s.write.ExecContext(ctx, "PRAGMA journal_mode = WAL"); err != nil {
		return err
	}
	if _, err := s.write.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		scope TEXT NOT NULL, name TEXT NOT NULL, applied_at INTEGER NOT NULL, PRIMARY KEY (scope, name))`); err != nil {
		return err
	}
	return s.MigratePlugin(ctx, "", migrations)
}

// migrating runs migrations in one transaction with foreign keys off, so a migration can
// rebuild a table other tables reference without cascading deletes into them, then refuses to
// commit if it applied any and left a reference dangling.
func (s *Store) migrating(ctx context.Context, apply func(*sql.Tx) error) error {
	conn, err := s.write.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return err
	}
	defer conn.ExecContext(context.WithoutCancel(ctx), "PRAGMA foreign_keys = ON")
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	applied := func() (n int, err error) {
		err = tx.QueryRowContext(ctx, "SELECT count(*) FROM schema_migrations").Scan(&n)
		return n, err
	}
	before, _ := applied()
	if err := apply(tx); err != nil {
		return err
	}
	if after, err := applied(); err != nil || after == before {
		return errors.Join(err, tx.Commit())
	}
	var table string
	var row, parent, index sql.NullString
	err = tx.QueryRowContext(ctx, "PRAGMA foreign_key_check").Scan(&table, &row, &parent, &index)
	if err == nil {
		return fmt.Errorf("migrations left %s rows referring to missing %s rows", table, parent.String)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return tx.Commit()
}

// Read gives a plugin queries against a consistent snapshot.
func (s *Store) Read(ctx context.Context, use func(*sql.Tx) error) error {
	return transact(ctx, s.read, &sql.TxOptions{ReadOnly: true}, use)
}

// Write serialises plugin writes with Studio's other SQLite transactions.
func (s *Store) Write(ctx context.Context, use func(*sql.Tx) error) error {
	defer s.writes.Add(1)
	var start time.Time
	err := transact(ctx, s.write, nil, func(tx *sql.Tx) error {
		start = time.Now()
		return use(tx)
	})
	// Studio writes through one connection, so a long transaction stalls every other write.
	if held := time.Since(start); !start.IsZero() && held > time.Second {
		var callers []string
		for skip := 1; skip <= 2; skip++ {
			if _, file, line, ok := runtime.Caller(skip); ok {
				callers = append(callers, fmt.Sprintf("%s:%d", filepath.Base(file), line))
			}
		}
		slog.Warn("A write transaction held the database", "for", held.Round(time.Millisecond), "callers", strings.Join(callers, " < "))
	}
	return err
}

// Writes counts what has been written, so whoever keeps a session or an account in memory reads it
// again once anything might have changed it. Every transaction counts, whatever it wrote, so no way of
// changing an account can be missed; job progress and other single statements don't.
func (s *Store) Writes() int64 { return s.writes.Load() }

// Names counts rebuilds of the names media's models and LoRAs go by.
func (s *Store) Names() int64 { return s.names.Load() }

// DryRun runs writes to see whether they would succeed, then rolls them back.
func (s *Store) DryRun(ctx context.Context, use func(*sql.Tx) error) error {
	tx, err := s.write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return use(tx)
}

func transact(ctx context.Context, db *sql.DB, options *sql.TxOptions, use func(*sql.Tx) error) error {
	tx, err := db.BeginTx(ctx, options)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := use(tx); err != nil {
		return err
	}
	err = tx.Commit()
	// A cancelled transaction rolls itself back, and Commit then reports that instead of the cancellation.
	if errors.Is(err, sql.ErrTxDone) && ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}
