package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"strconv"
	"strings"
	"time"
)

// checkMigrationNames requires each name to start with a numeric prefix that is unique
// and strictly increasing in name order, so every database applies the same sequence.
func checkMigrationNames(steps []Migration) error {
	last := -1
	for _, step := range steps {
		prefix, _, ok := strings.Cut(step.Name, "_")
		n, err := strconv.Atoi(prefix)
		if !ok || err != nil {
			return fmt.Errorf("migration %s: expected a numeric prefix such as 001_", step.Name)
		}
		if n <= last {
			return fmt.Errorf("migration %s: its number must be higher than every earlier migration's", step.Name)
		}
		last = n
	}
	return nil
}

// Migration is one step of a migration set.
type Migration struct{ Name, SQL string }

// history lists the steps folded into a set's history.sql, each under a line naming it.
func history(source fs.FS) ([]Migration, error) {
	folded, err := fs.ReadFile(source, "history.sql")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	var steps []Migration
	for _, part := range strings.Split("\n"+string(folded), "\n-- migration: ")[1:] {
		name, query, _ := strings.Cut(part, "\n")
		steps = append(steps, Migration{strings.TrimRight(name, "\r"), query})
	}
	return steps, err
}

// Migrations lists a set's steps in name order: its history, then the numbered files added since.
func Migrations(source fs.FS) ([]Migration, error) {
	steps, err := history(source)
	if err != nil {
		return nil, err
	}
	files, err := fs.Glob(source, "*.sql")
	if err != nil {
		return nil, err
	}
	for _, name := range files {
		if name == "baseline.sql" || name == "history.sql" {
			continue
		}
		query, err := fs.ReadFile(source, name)
		if err != nil {
			return nil, err
		}
		steps = append(steps, Migration{name, string(query)})
	}
	return steps, checkMigrationNames(steps)
}

// applyMigrations runs, in name order, the steps of one migration set that the database has not
// recorded. A database with none of them starts from baseline.sql, the schema history.sql leaves,
// and records that history as applied.
func applyMigrations(ctx context.Context, tx *sql.Tx, scope string, source fs.FS) error {
	steps, err := Migrations(source)
	if err != nil {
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
	if len(applied) == 0 {
		folded, err := history(source)
		if err != nil {
			return err
		}
		if len(folded) > 0 {
			baseline, err := fs.ReadFile(source, "baseline.sql")
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, string(baseline)); err != nil {
				return fmt.Errorf("%s baseline: %w", label(scope), err)
			}
		}
		for _, step := range folded {
			if err := record(step.Name); err != nil {
				return err
			}
			applied[step.Name] = true
		}
	}
	known, latest := 0, -1
	for i, step := range steps {
		if applied[step.Name] {
			known++
			latest = i
		}
	}
	if known != len(applied) {
		return fmt.Errorf("%s has migrations this Studio binary does not know", label(scope))
	}
	for i, step := range steps {
		if applied[step.Name] {
			continue
		}
		if i < latest {
			return fmt.Errorf("%s migration %s sorts before the applied %s; renumber it after the latest", label(scope), step.Name, steps[latest].Name)
		}
		if _, err := tx.ExecContext(ctx, step.SQL); err != nil {
			return fmt.Errorf("%s migration %s: %w", label(scope), step.Name, err)
		}
		if err := record(step.Name); err != nil {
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
