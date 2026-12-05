package media

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// DeleteGallery purges every item of an account with its files, a batch at a time, telling
// the account which items went with each batch. It returns how many items it took.
func (f *Files) DeleteGallery(ctx context.Context, actor, account int64) (int64, error) {
	var total int64
	for {
		f.mu.Lock()
		batch, err := f.db.PurgeGalleryBatch(ctx, actor, account, 500)
		if err == nil {
			for _, item := range batch {
				if err := f.cleanBlob(context.WithoutCancel(ctx), item.Path); err != nil {
					slog.Error("remove purged media blob", "error", err)
				}
			}
		}
		f.mu.Unlock()
		if err != nil || len(batch) == 0 {
			return total, err
		}
		ids := make([]int64, len(batch))
		for i, item := range batch {
			ids[i] = item.ID
		}
		total += int64(len(ids))
		f.hub.Publish(account, "gallery.purged", struct {
			IDs []int64 `json:"ids"`
		}{ids})
	}
}

// originalSize is the bytes an original takes, in Studio's storage or the legacy media folder;
// 0 when it can't be read.
func (f *Files) originalSize(record store.Media) int64 {
	var info os.FileInfo
	var err error
	if name, ok := strings.CutPrefix(record.Path, LegacyPrefix); ok {
		if f.legacy == nil {
			return 0
		}
		info, err = f.legacy.Stat(filepath.FromSlash(name))
	} else {
		info, err = os.Stat(filepath.Join(f.root, record.Path))
	}
	if err != nil {
		return 0
	}
	return info.Size()
}

// Measure records the size of media stored before Studio kept sizes, once, at start.
func (f *Files) Measure(ctx context.Context) {
	for ctx.Err() == nil {
		items, err := f.db.UnmeasuredMedia(ctx, 500)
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
			size := f.originalSize(item)
			if thumb, err := os.Stat(f.thumbPath(item.Path)); err == nil {
				size += thumb.Size()
			}
			sizes[item.ID] = size
		}
		if err := f.db.SetMediaSizes(ctx, sizes); err != nil {
			if ctx.Err() == nil {
				slog.Error("measure stored media", "error", err)
			}
			return
		}
	}
}
