package media

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/maxexcloo/studio/internal/store"
)

// Import copies a legacy original into Studio's storage and records it; Synced announces it.
func (f *Files) Import(ctx context.Context, ref store.LegacyRef, input Input) (int64, error) {
	batch, err := f.NewBatch()
	if err != nil {
		input.Body.Close()
		return 0, err
	}
	defer batch.Close()
	if err := batch.Add(ctx, input); err != nil {
		return 0, err
	}
	item := batch.items[0]
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.installPending(ctx, batch, []store.Media{item.record}); err != nil {
		return 0, err
	}
	if err := f.record(ctx, ref, &item.record); err != nil {
		_ = f.cleanBlob(context.WithoutCancel(ctx), item.record.Path)
		return 0, err
	}
	f.queueDisplays(item.record)
	return item.record.ID, nil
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
