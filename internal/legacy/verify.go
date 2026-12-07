package legacy

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

// Verify checks that an import copied every legacy original Studio's media name: none still
// names the legacy media folder, and each of samples random copies matches its legacy original
// and has its thumbnail. It only reads legacy, from a snapshot in the data directory.
func Verify(ctx context.Context, from, to string, samples int, out io.Writer) error {
	db, err := store.Open(ctx, filepath.Join(to, database))
	if err != nil {
		return err
	}
	defer db.Close()
	files, err := media.New(filepath.Join(to, "studio"), db, events.New())
	if err != nil {
		return err
	}
	files.UseLegacy(from)
	scratch, err := snapshotDir(to)
	if err != nil {
		return err
	}
	src, err := openSource(ctx, from, scratch)
	if err != nil {
		return err
	}
	defer src.close()

	var left, images, videos, upscales, trashed, copied, originals, bytes int64
	var keys []string
	err = db.Read(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT count(*),coalesce(sum(kind='image'),0),coalesce(sum(kind='video'),0),
			coalesce(sum(action='upscale'),0),coalesce(sum(deleted_at IS NOT NULL),0) FROM media WHERE path LIKE 'legacy:%'`).
			Scan(&left, &images, &videos, &upscales, &trashed)
		if err != nil {
			return err
		}
		err = tx.QueryRowContext(ctx, `SELECT count(*),count(DISTINCT path),coalesce((SELECT sum(b) FROM (SELECT max(bytes) AS b FROM media
			WHERE legacy_key IS NOT NULL AND path NOT LIKE 'legacy:%' GROUP BY path)),0)
			FROM media WHERE legacy_key IS NOT NULL AND path NOT LIKE 'legacy:%'`).Scan(&copied, &originals, &bytes)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT legacy_key FROM media WHERE legacy_key IS NOT NULL AND path NOT LIKE 'legacy:%'
			ORDER BY random() LIMIT ?`, samples)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			if err := rows.Scan(&key); err != nil {
				return err
			}
			keys = append(keys, key)
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "Media naming legacy originals: %d (%d images, %d videos, %d upscales, %d trashed)\n", left, images, videos, upscales, trashed)
	fmt.Fprintf(out, "Copied: %d media, %d originals, %d bytes with thumbnails\n", copied, originals, bytes)
	var failed int
	for _, key := range keys {
		if err := check(ctx, db, src, files, key); err != nil {
			failed++
			fmt.Fprintf(out, "- %s: %v\n", key, err)
		}
	}
	fmt.Fprintf(out, "Spot checks: %d of %d passed\n", len(keys)-failed, len(keys))
	if left > 0 || failed > 0 {
		return errors.New("legacy copy is incomplete")
	}
	return nil
}

// check compares the copy Studio holds of a legacy gallery row's original, or of its upscale,
// with the original, and looks for its thumbnail unless Studio recorded it without one.
func check(ctx context.Context, db *store.Store, src *source, files *media.Files, key string) error {
	var record store.Media
	err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT path,coalesce(bytes,0) FROM media WHERE legacy_key=?", key).Scan(&record.Path, &record.Bytes)
	})
	if err != nil {
		return err
	}
	row, upscale := strings.CutSuffix(key, upscaleSuffix)
	var value string
	if err := src.db.QueryRowContext(ctx, "SELECT value FROM studio_gallery WHERE key=?", row).Scan(&value); err != nil {
		return fmt.Errorf("read legacy row: %w", err)
	}
	var item legacyItem
	if err := json.Unmarshal([]byte(value), &item); err != nil {
		return err
	}
	if upscale {
		item = legacyItem{ID: item.ID, Type: item.Type, URL: item.Upscale.URL}
	}
	name, err := item.mediaName()
	if err != nil {
		return err
	}
	legacySize, legacySum, err := digest(files, store.Media{Path: media.LegacyPrefix + name}, false)
	if err != nil {
		return fmt.Errorf("read legacy original: %w", err)
	}
	size, sum, err := digest(files, record, false)
	if err != nil {
		return fmt.Errorf("read copy: %w", err)
	}
	if size != legacySize || sum != legacySum || filepath.Base(record.Path) != sum {
		return fmt.Errorf("copy %s (%d bytes) differs from legacy %s (%d bytes, sha256 %s)", record.Path, size, name, legacySize, legacySum)
	}
	if _, _, err := digest(files, record, true); err != nil && record.Bytes != size {
		return fmt.Errorf("thumbnail: %w", err)
	}
	return nil
}

func digest(files *media.Files, record store.Media, thumb bool) (int64, string, error) {
	file, err := files.Open(record, thumb)
	if err != nil {
		return 0, "", err
	}
	defer file.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	return size, hex.EncodeToString(hash.Sum(nil)), err
}
