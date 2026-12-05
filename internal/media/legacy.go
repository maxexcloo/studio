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

var ErrThumbnail = errors.New("Studio could not make a thumbnail")

// Import copies a legacy original into Studio's storage and records it.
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
	return item.record.ID, nil
}

// Reference records a legacy original where it lies, with a thumbnail in Studio's storage.
func (f *Files) Reference(ctx context.Context, ref store.LegacyRef, record store.Media) (int64, error) {
	thumb := f.thumbPath(record.Path)
	if thumb == "" {
		return 0, os.ErrInvalid
	}
	if _, err := os.Stat(thumb); errors.Is(err, os.ErrNotExist) {
		if err := f.legacyThumbnail(ctx, record, thumb); err != nil {
			return 0, err
		}
	} else if err != nil {
		return 0, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	// The reaper may have removed an unused thumbnail since; the next sync makes it again.
	if _, err := os.Stat(thumb); err != nil {
		return 0, fmt.Errorf("%w: %w", ErrThumbnail, err)
	}
	err := f.record(ctx, ref, &record)
	return record.ID, err
}

func (f *Files) legacyThumbnail(ctx context.Context, record store.Media, thumb string) error {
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
	if err != nil {
		return err
	}
	if current, err := f.db.Media(ctx, item.AccountID, item.ID); err == nil {
		kind := "media.updated"
		if previous == "" {
			kind = "media.created"
		}
		f.hub.Publish(item.AccountID, kind, current)
	}
	if previous != "" && previous != item.Path {
		return f.cleanBlob(ctx, previous)
	}
	return nil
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
