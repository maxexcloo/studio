package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/disk"
)

// keptCopies is how many copies from before a migration stay beside the database.
const keptCopies = 2

// openUnmigrated opens a database to read as it stands.
func openUnmigrated(path string) (*sql.DB, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	return sql.Open("sqlite", sqliteFileURI(path, url.Values{"_pragma": {"busy_timeout(5000)", "query_only(ON)"}}))
}

// copyBefore copies the database, once a start, when a migration set it already uses has steps to
// apply. A set it has never used only comes with a new database or a plugin just turned on, which an
// older Studio ignores.
func (s *Store) copyBefore(ctx context.Context, sets []PluginMigrations) error {
	upgrade := false
	for _, set := range sets {
		steps, err := Migrations(set.Source)
		if err != nil {
			return err
		}
		applied, err := appliedMigrations(ctx, s.write, set.Plugin)
		if err != nil {
			return err
		}
		pending, err := pendingMigrations(set.Plugin, steps, applied)
		if errors.Is(err, errUnknownMigrations) {
			return s.nameCopy(ctx, set.Plugin, steps, err)
		}
		if err != nil {
			return err
		}
		upgrade = upgrade || len(applied) > 0 && len(pending) > 0
	}
	if !upgrade || s.copied {
		return nil
	}
	if err := s.copyDatabase(ctx); err != nil {
		return fmt.Errorf("copy the database before its migrations: %w", err)
	}
	s.copied = true
	return nil
}

// copyDatabase writes the database beside itself, named for its schema: Studio's own latest
// migration, then how many it and its plugins have applied. Starting again after a failed migration
// so replaces that schema's copy rather than pushing out an older one.
func (s *Store) copyDatabase(ctx context.Context) error {
	var version, applied, size int64
	if err := s.write.QueryRowContext(ctx, `SELECT (SELECT max(CAST(name AS INTEGER)) FROM schema_migrations WHERE scope=''),
		(SELECT count(*) FROM schema_migrations), (page_count - freelist_count) * page_size
		FROM pragma_page_count, pragma_freelist_count, pragma_page_size`).Scan(&version, &applied, &size); err != nil {
		return err
	}
	dir := filepath.Dir(s.path)
	if free, _, _, ok := disk.Usage(dir); ok && free < size {
		return fmt.Errorf("%s needs %d MB free and has %d MB", dir, size>>20+1, free>>20)
	}
	start := time.Now()
	to := filepath.Join(dir, fmt.Sprintf("studio-schema-%d-%d.sqlite", version, applied))
	unfinished := to + ".tmp"
	if err := os.Remove(unfinished); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	defer os.Remove(unfinished)
	if _, err := s.write.ExecContext(ctx, "VACUUM INTO ?", unfinished); err != nil {
		return err
	}
	if err := syncFile(unfinished); err != nil {
		return err
	}
	if err := os.Rename(unfinished, to); err != nil {
		return err
	}
	slog.Info("Studio copied its database before migrating it", "copy", to, "took", time.Since(start).Round(time.Millisecond))
	copies, err := s.copies()
	if err != nil {
		return err
	}
	for _, old := range copies[min(keptCopies, len(copies)):] {
		if err := os.Remove(old); err != nil {
			return err
		}
	}
	return nil
}

func syncFile(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	return errors.Join(file.Sync(), file.Close())
}

// copies lists the copies beside the database, newest first.
func (s *Store) copies() ([]string, error) {
	paths, err := filepath.Glob(filepath.Join(filepath.Dir(s.path), "studio-schema-*.sqlite"))
	if err != nil {
		return nil, err
	}
	made := map[string]time.Time{}
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return nil, err
		}
		made[path] = info.ModTime()
	}
	slices.SortFunc(paths, func(a, b string) int { return made[b].Compare(made[a]) })
	return paths, nil
}

// nameCopy adds to err the newest copy whose migrations of scope this binary knows, if there is one.
func (s *Store) nameCopy(ctx context.Context, scope string, steps []Migration, err error) error {
	copies, _ := s.copies()
	for _, path := range copies {
		db, openErr := openUnmigrated(path)
		if openErr != nil {
			continue
		}
		applied, readErr := appliedMigrations(ctx, db, scope)
		db.Close()
		if readErr != nil {
			continue
		}
		if _, unknown := pendingMigrations(scope, steps, applied); unknown == nil {
			return fmt.Errorf("%w; run the newer Studio again, or restore the copy from before them, %s", err, path)
		}
	}
	return err
}
