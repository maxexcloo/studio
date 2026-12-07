package media

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/maxexcloo/studio/internal/store"
)

// CopyLegacy copies each original media name in the legacy media folder into Studio's storage,
// with the thumbnail and display copy made of it, and points the media at the copy. It tells
// report each original's bytes, or why it could not read the original, which it passes over.
func (f *Files) CopyLegacy(ctx context.Context, report func(path string, size int64, err error)) error {
	paths, err := f.db.LegacyPaths(ctx)
	if err != nil {
		return err
	}
	for _, path := range paths {
		size, err := f.copyLegacy(ctx, path)
		if err != nil && !errors.Is(err, os.ErrNotExist) && !errors.Is(err, os.ErrPermission) {
			return err
		}
		report(path, size, err)
	}
	return nil
}

func (f *Files) copyLegacy(ctx context.Context, from string) (int64, error) {
	source, err := f.Open(store.Media{Path: from}, false)
	if err != nil {
		return 0, err
	}
	defer source.Close()
	dir, err := os.MkdirTemp(f.root, ".staging-")
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(dir)
	staged := filepath.Join(dir, "original")
	file, err := os.Create(staged)
	if err != nil {
		return 0, err
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), source)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return 0, err
	}
	digest := hex.EncodeToString(hash.Sum(nil))
	to := filepath.Join(digest[:2], digest)
	thumb := f.thumbPath(from)
	if _, err := os.Stat(thumb); errors.Is(err, os.ErrNotExist) {
		// The reaper may have removed it; an original ffmpeg can't read stays without one.
		thumb = filepath.Join(dir, "thumb.webp")
		if f.thumbnail(ctx, staged, thumb) != nil && ctx.Err() != nil {
			return 0, ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.db.RecordPendingBlobs(ctx, []store.Media{{Path: to}}); err != nil {
		return 0, err
	}
	if err := os.MkdirAll(filepath.Join(f.root, digest[:2]), 0o700); err != nil {
		return 0, err
	}
	if err := os.Link(staged, filepath.Join(f.root, to)); err != nil && !errors.Is(err, os.ErrExist) {
		return 0, err
	}
	bytes := size
	for old, name := range map[string]string{thumb: f.thumbPath(to), f.derivedPath(from, displaySuffix): f.derivedPath(to, displaySuffix)} {
		if err := os.Link(old, name); err != nil && !errors.Is(err, os.ErrNotExist) && !errors.Is(err, os.ErrExist) {
			return 0, err
		}
	}
	if thumb, err := os.Stat(f.thumbPath(to)); err == nil {
		bytes += thumb.Size()
	}
	if err := f.db.MoveMedia(ctx, from, to, bytes); err != nil {
		return 0, err
	}
	return size, f.cleanBlob(ctx, from)
}

// Reference records a legacy original where it lies, once LegacyThumbnail has made its
// thumbnail, or without one when thumbless says none could be made; Synced announces it.
func (f *Files) Reference(ctx context.Context, ref store.LegacyRef, record store.Media, thumbless bool) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	record.Bytes = f.OriginalSize(record)
	if !thumbless {
		// The reaper may have removed an unused thumbnail since; the next sync makes it again.
		thumb, err := os.Stat(f.thumbPath(record.Path))
		if err != nil {
			return 0, fmt.Errorf("%w: %w", ErrThumbnail, err)
		}
		record.Bytes += thumb.Size()
	}
	err := f.record(ctx, ref, &record)
	if errors.Is(err, store.ErrLegacyDeleted) {
		// Studio deleted it during this sync.
		_ = f.cleanBlob(context.WithoutCancel(ctx), record.Path)
	} else if err == nil {
		f.queueDisplays(record)
	}
	return record.ID, err
}

// LegacyThumbnail makes the thumbnail of a legacy original in Studio's storage unless it exists.
func (f *Files) LegacyThumbnail(ctx context.Context, record store.Media) error {
	thumb := f.thumbPath(record.Path)
	if thumb == "" {
		return os.ErrInvalid
	}
	if _, err := os.Stat(thumb); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	source, err := f.original(record)
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp(f.root, ".staging-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	staged := filepath.Join(dir, "thumb.webp")
	if err := f.thumbnail(ctx, source, staged); err != nil {
		return fmt.Errorf("%w: %w", ErrThumbnail, err)
	}
	if err := os.MkdirAll(filepath.Dir(thumb), 0o700); err != nil {
		return err
	}
	return os.Rename(staged, thumb)
}

func (f *Files) record(ctx context.Context, ref store.LegacyRef, item *store.Media) error {
	previous, err := f.db.ImportMedia(ctx, ref, item)
	if err != nil || previous == "" || previous == item.Path {
		return err
	}
	return f.cleanBlob(ctx, previous)
}

// Synced tells an account's clients that a legacy pass created or changed these media, once per
// batch rather than once for each.
func (f *Files) Synced(account int64, ids []int64) {
	f.hub.Publish(account, "media.synced", struct {
		IDs []int64 `json:"ids"`
	}{ids})
}

// RemoveLegacy deletes imported media whose legacy gallery row is gone; keep lists the rows that remain.
func (f *Files) RemoveLegacy(ctx context.Context, keep []string) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	removed, err := f.db.RemoveLegacyMedia(ctx, keep)
	for _, m := range removed {
		f.hub.Publish(m.AccountID, "media.purged", struct {
			ID int64 `json:"id"`
		}{m.ID})
		if err := f.cleanBlob(context.WithoutCancel(ctx), m.Path); err != nil {
			slog.Error("remove legacy media blob", "error", err)
		}
	}
	return len(removed), err
}
