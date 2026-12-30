package database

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

// History lists the steps folded into a set's history.sql, each under a line naming it.
func History(source fs.FS) ([]Migration, error) {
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
	steps, err := History(source)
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

// Querier is a database, connection or transaction to read from.
type Querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

// appliedMigrations names the steps of one migration set the database has recorded.
func appliedMigrations(ctx context.Context, db Querier, scope string) (map[string]bool, error) {
	rows, err := db.QueryContext(ctx, "SELECT name FROM schema_migrations WHERE scope=?", scope)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	applied := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		applied[name] = true
	}
	return applied, rows.Err()
}

// errUnknownMigrations is a database a newer Studio has migrated.
var errUnknownMigrations = errors.New("has migrations this Studio binary does not know")

// pendingMigrations lists the steps not yet applied, refusing a database this binary can't bring up to date.
func pendingMigrations(scope string, steps []Migration, applied map[string]bool) ([]Migration, error) {
	known, latest := 0, -1
	for i, step := range steps {
		if applied[step.Name] {
			known++
			latest = i
		}
	}
	if known != len(applied) {
		return nil, fmt.Errorf("%s %w", label(scope), errUnknownMigrations)
	}
	var pending []Migration
	for i, step := range steps {
		if applied[step.Name] {
			continue
		}
		if i < latest {
			return nil, fmt.Errorf("%s migration %s sorts before the applied %s; renumber it after the latest", label(scope), step.Name, steps[latest].Name)
		}
		pending = append(pending, step)
	}
	return pending, nil
}

// applyMigrations runs, in name order, the steps of one migration set that the database has not
// recorded. A database with none of them starts from baseline.sql, the schema history.sql leaves,
// and records that history as applied.
func applyMigrations(ctx context.Context, tx *sql.Tx, scope string, source fs.FS) error {
	steps, err := Migrations(source)
	if err != nil {
		return err
	}
	applied, err := appliedMigrations(ctx, tx, scope)
	if err != nil {
		return err
	}
	record := func(name string) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO schema_migrations VALUES (?,?,?)", scope, name, time.Now().UnixMilli())
		return err
	}
	if len(applied) == 0 {
		folded, err := History(source)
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
	pending, err := pendingMigrations(scope, steps, applied)
	if err != nil {
		return err
	}
	for _, step := range pending {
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

type SchemaVersions struct {
	Store   int            `json:"store"`
	Plugins map[string]int `json:"plugins"`
}

func (s *DB) SchemaVersions(ctx context.Context) (SchemaVersions, error) {
	out := SchemaVersions{Plugins: map[string]int{}}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT scope,count(*) FROM schema_migrations GROUP BY scope")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			var version int
			if err := rows.Scan(&name, &version); err != nil {
				return err
			}
			if name == "" {
				out.Store = version
			} else {
				out.Plugins[name] = version
			}
		}
		return rows.Err()
	})
	return out, err
}
