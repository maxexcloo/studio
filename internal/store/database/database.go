// Package database opens Studio's SQLite file, brings its schema up to date and runs its transactions.
// It knows no table but schema_migrations.
package database

import (
	"context"
	"database/sql"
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

// DB is Studio's database. The rest of Studio uses Read, Write and DryRun; only internal/store may use
// the connections, for its single statements (boundaries_test.go).
type DB struct {
	// ReadDB holds up to 12 connections that can't write, and WriteDB the only one that can.
	ReadDB, WriteDB *sql.DB
	path            string
	// copied is whether this start has copied the database before its first migration.
	copied bool
	// writes counts the writes that may have changed who is signed in or what they may do.
	writes atomic.Int64
	// statements holds, by its text, each read every request makes, compiled once a connection.
	statements sync.Map
}

// Open opens the database at path through driver, and applies migrations.
func Open(ctx context.Context, path, driver string, migrations fs.FS) (*DB, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	query := url.Values{"_pragma": {"foreign_keys(ON)", "busy_timeout(5000)", "synchronous(NORMAL)",
		// 16 MB of pages for each connection. Sorts stay in SQLite's own cache and spill from it, as
		// temp_store(MEMORY) made counting a searched gallery's facets a third slower.
		"cache_size(-16000)"}}
	dsn := sqliteFileURI(path, query)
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
	s := &DB{ReadDB: read, WriteDB: write, path: path}
	if err := s.migrate(ctx, migrations); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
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

// Prepared is a read of fixed text that SQLite compiles once for each connection rather than on
// every call. A read whose text varies would grow the store, so it is for the few every request makes.
func (s *DB) Prepared(ctx context.Context, query string) (*sql.Stmt, error) {
	if kept, ok := s.statements.Load(query); ok {
		return kept.(*sql.Stmt), nil
	}
	statement, err := s.ReadDB.PrepareContext(ctx, query)
	if err != nil {
		return nil, err
	}
	if kept, raced := s.statements.LoadOrStore(query, statement); raced {
		statement.Close()
		return kept.(*sql.Stmt), nil
	}
	return statement, nil
}

// KeepOptimised refreshes the planner's statistics each day until ctx ends, as Studio may run for
// months after opening gathered them.
func (s *DB) KeepOptimised(ctx context.Context) {
	daily := time.NewTicker(24 * time.Hour)
	defer daily.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-daily.C:
			if err := s.Optimise(ctx); err != nil && ctx.Err() == nil {
				slog.Warn("refresh the database's statistics", "error", err)
			}
		}
	}
}

// Optimise analyses the tables that have changed enough to need it, reading a sample of each.
func (s *DB) Optimise(ctx context.Context) error {
	conn, err := s.WriteDB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	start := time.Now()
	_, err = conn.ExecContext(ctx, "PRAGMA optimize")
	held("Refreshing the database's statistics held it", start, longWrite)
	return err
}

func (s *DB) Close() {
	s.ReadDB.Close()
	s.WriteDB.Close()
}

func (s *DB) migrate(ctx context.Context, migrations fs.FS) error {
	if _, err := s.WriteDB.ExecContext(ctx, "PRAGMA journal_mode = WAL"); err != nil {
		return err
	}
	if _, err := s.WriteDB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		scope TEXT NOT NULL, name TEXT NOT NULL, applied_at INTEGER NOT NULL, PRIMARY KEY (scope, name))`); err != nil {
		return err
	}
	return s.MigratePlugin(ctx, "", migrations)
}

// migrating runs migrations in one transaction with foreign keys off, so a migration can
// rebuild a table other tables reference without cascading deletes into them, then refuses to
// commit if it applied any and left a reference dangling.
func (s *DB) migrating(ctx context.Context, apply func(*sql.Tx) error) error {
	conn, err := s.WriteDB.Conn(ctx)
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
func (s *DB) Read(ctx context.Context, use func(*sql.Tx) error) error {
	var start time.Time
	err := transact(ctx, s.ReadDB, &sql.TxOptions{ReadOnly: true}, func(tx *sql.Tx) error {
		start = time.Now()
		return use(tx)
	})
	held("A read transaction held one of the database's connections", start, longRead)
	return err
}

// Write serialises plugin writes with Studio's other SQLite transactions.
func (s *DB) Write(ctx context.Context, use func(*sql.Tx) error) error {
	defer s.writes.Add(1)
	var start time.Time
	err := transact(ctx, s.WriteDB, nil, func(tx *sql.Tx) error {
		start = time.Now()
		return use(tx)
	})
	held("A write transaction held the database", start, longWrite)
	return err
}

// longWrite and longRead are how long a transaction may hold its connection before the log names it. Studio
// writes through one, so a long write stalls every other, and reads share 12.
const (
	longWrite = time.Second
	longRead  = 3 * time.Second
)

// held logs that a connection was held since start, zero where none was had, for longer than most, and who
// called the function that calls it.
func held(what string, start time.Time, most time.Duration) {
	took := time.Since(start)
	if start.IsZero() || took <= most {
		return
	}
	var callers []string
	for skip := 2; skip <= 3; skip++ {
		if _, file, line, ok := runtime.Caller(skip); ok {
			callers = append(callers, fmt.Sprintf("%s:%d", filepath.Base(file), line))
		}
	}
	slog.Warn(what, "for", took.Round(time.Millisecond), "callers", strings.Join(callers, " < "))
}

// Writes counts what has been written, so whoever keeps a session or an account in memory reads it
// again once anything might have changed it. Every transaction counts, whatever it wrote, so no way of
// changing an account can be missed; job progress and other single statements don't.
func (s *DB) Writes() int64 { return s.writes.Load() }

// Wrote counts a single statement that changed who is signed in, as Write counts its transactions.
func (s *DB) Wrote() { s.writes.Add(1) }

// DryRun runs writes to see whether they would succeed, then rolls them back.
func (s *DB) DryRun(ctx context.Context, use func(*sql.Tx) error) error {
	tx, err := s.WriteDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	start := time.Now()
	err = use(tx)
	held("A trial write held the database", start, longWrite)
	return err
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

// Scanner is a row to read, alone or from several.
type Scanner interface {
	Scan(...any) error
}
