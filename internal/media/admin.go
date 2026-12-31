package media

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"

	"github.com/maxexcloo/studio/internal/disk"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
)

// DeleteGallery purges every item of an account with its files, a batch at a time, telling
// the account which items went with each batch. It returns how many items it took.
func (f *Files) DeleteGallery(ctx context.Context, actor, account int64) (int64, error) {
	return f.purge(ctx, account, func() ([]items.PurgedMedia, error) { return f.db.Items.PurgeGalleryBatch(ctx, actor, account, 500) })
}

// EraseGallery is DeleteGallery for a deleted account being erased.
func (f *Files) EraseGallery(ctx context.Context, account int64) error {
	_, err := f.purge(ctx, account, func() ([]items.PurgedMedia, error) { return f.db.EraseGalleryBatch(ctx, account, 500) })
	return err
}

func (f *Files) purge(ctx context.Context, account int64, next func() ([]items.PurgedMedia, error)) (int64, error) {
	var total int64
	for {
		batch, err := next()
		if err != nil || len(batch) == 0 {
			return total, err
		}
		for _, item := range batch {
			f.mu.Lock()
			err := f.cleanBlob(context.WithoutCancel(ctx), item.Path)
			f.mu.Unlock()
			if err != nil {
				slog.Error("remove purged media blob", "error", err)
			}
		}
		ids := make([]int64, len(batch))
		for i, item := range batch {
			ids[i] = item.ID
		}
		total += int64(len(ids))
		items.GalleryPurged.Publish(f.hub.Publish, account, events.IDs{IDs: ids})
	}
}

// OriginalSize is the bytes an original takes, or 0 when it can't be read.
func (f *Files) OriginalSize(record items.Media) int64 {
	info, err := f.dir.Stat(record.Path)
	if err != nil {
		return 0
	}
	return info.Size()
}

// Measure records the size of media stored before Studio kept sizes, once, at start.
func (f *Files) Measure(ctx context.Context) {
	for ctx.Err() == nil {
		items, err := f.db.Items.UnmeasuredMedia(ctx, 500)
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("measure stored media", "error", err)
			}
			return
		}
		if len(items) == 0 {
			return
		}
		sizes := make(map[int64]int64, len(items))
		for _, item := range items {
			size := f.OriginalSize(item)
			if thumb, err := os.Stat(f.thumbPath(item.Path)); err == nil {
				size += thumb.Size()
			}
			sizes[item.ID] = size
		}
		if err := f.db.Items.SetMediaSizes(ctx, sizes); err != nil {
			if ctx.Err() == nil {
				slog.Error("measure stored media", "error", err)
			}
			return
		}
	}
}

// MeasureDimensions fills in the size of stored media recorded as 0 by 0, once, at start.
func (f *Files) MeasureDimensions(ctx context.Context) {
	var after int64
	for ctx.Err() == nil {
		items, err := f.db.Items.UnsizedMedia(ctx, after, 200)
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("measure media dimensions", "error", err)
			}
			return
		}
		if len(items) == 0 {
			return
		}
		sizes := map[int64][2]int{}
		for _, item := range items {
			after = item.ID
			var width, height int
			if item.MIME == "image/jpeg" {
				width, height, err = jpegSize(f.original(item))
			} else {
				var probed videoInfo
				probed, err = probeMedia(ctx, f.original(item))
				width, height = probed.width, probed.height
			}
			if err != nil || width <= 0 || height <= 0 {
				slog.Debug("measure media dimensions", "id", item.ID, "error", err)
				continue
			}
			sizes[item.ID] = [2]int{width, height}
		}
		if err := f.db.Items.SetMediaDimensions(ctx, sizes); err != nil {
			if ctx.Err() == nil {
				slog.Error("measure media dimensions", "error", err)
			}
			return
		}
	}
}

// Writable reports whether Studio can write to its storage, by making and removing a file there.
func (f *Files) Writable() error {
	file, err := os.CreateTemp(f.root, ".ready-")
	if err != nil {
		return err
	}
	return errors.Join(file.Close(), os.Remove(file.Name()))
}

// minRoom is the free space Studio keeps clear, enough for its largest result and what is made from it.
const minRoom = 512 << 20

// Room reports whether Studio can keep new results: its storage is writable and has minRoom free.
func (f *Files) Room() error {
	if err := f.Writable(); err != nil {
		return err
	}
	if left, _, _, ok := disk.Usage(f.root); ok && left < minRoom {
		return fmt.Errorf("only %d MiB is free", left>>20)
	}
	return nil
}

// Scratch makes a folder in Studio's storage for files on their way in; the caller removes it.
func (f *Files) Scratch() (string, error) {
	return os.MkdirTemp(f.root, ".staging-upload-")
}
