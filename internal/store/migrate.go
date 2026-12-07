package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strconv"
	"strings"
	"time"
)

// CheckMigrationNames requires each file to start with a numeric prefix that is unique
// and strictly increasing in name order, so every database applies the same sequence.
func CheckMigrationNames(names []string) error {
	last := -1
	for _, name := range names {
		prefix, _, ok := strings.Cut(path.Base(name), "_")
		n, err := strconv.Atoi(prefix)
		if !ok || err != nil {
			return fmt.Errorf("migration %s: expected a numeric prefix such as 001_", name)
		}
		if n <= last {
			return fmt.Errorf("migration %s: its number must be higher than every earlier migration's", name)
		}
		last = n
	}
	return nil
}

// applyMigrations runs, in name order, the files of one migration set that the database
// has not recorded. A database first seen by this runner counts its first counted files
// as applied, from the version it kept before migrations were recorded by name.
func applyMigrations(ctx context.Context, tx *sql.Tx, scope string, source fs.FS, pattern string, counted int) error {
	files, err := fs.Glob(source, pattern)
	if err != nil {
		return err
	}
	if err := CheckMigrationNames(files); err != nil {
		return err
	}
	applied := map[string]bool{}
	rows, err := tx.QueryContext(ctx, "SELECT name FROM schema_migrations WHERE scope=?", scope)
	if err != nil {
		return err
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			return err
		}
		applied[name] = true
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	record := func(name string) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO schema_migrations VALUES (?,?,?)", scope, name, time.Now().UnixMilli())
		return err
	}
	if len(applied) == 0 && counted > 0 {
		if counted > len(files) {
			return fmt.Errorf("%s schema version %d is newer than this Studio binary", label(scope), counted)
		}
		for _, name := range files[:counted] {
			applied[path.Base(name)] = true
			if err := record(path.Base(name)); err != nil {
				return err
			}
		}
	}
	known, latest := 0, -1
	for i, name := range files {
		if applied[path.Base(name)] {
			known++
			latest = i
		}
	}
	if known != len(applied) {
		return fmt.Errorf("%s has migrations this Studio binary does not know", label(scope))
	}
	for i, name := range files {
		base := path.Base(name)
		if applied[base] {
			continue
		}
		if i < latest {
			return fmt.Errorf("%s migration %s sorts before the applied %s; renumber it after the latest", label(scope), base, path.Base(files[latest]))
		}
		query, err := fs.ReadFile(source, name)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, string(query)); err != nil {
			return fmt.Errorf("%s migration %s: %w", label(scope), base, err)
		}
		if err := record(base); err != nil {
			return err
		}
	}
	return nil
}

func label(scope string) string {
	if scope == "" {
		return "Studio"
	}
	return "plugin " + scope
}
