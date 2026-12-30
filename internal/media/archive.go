package media

import (
	"context"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
)

// ArchiveUnrated archives results nobody rated or used once they are days old, hourly, telling
// each account which items left its gallery.
func (f *Files) ArchiveUnrated(ctx context.Context, days int) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if err := f.archiveUnrated(ctx, time.Now().AddDate(0, 0, -days).UnixMilli()); err != nil && ctx.Err() == nil {
			slog.Error("archive unrated media", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (f *Files) archiveUnrated(ctx context.Context, before int64) error {
	for {
		batch, err := f.db.Items.ArchiveUnrated(ctx, before, 500)
		if err != nil || len(batch) == 0 {
			return err
		}
		for account, ids := range batch {
			items.GalleryPurged.Publish(f.hub.Publish, account, events.IDs{IDs: ids})
		}
	}
}
