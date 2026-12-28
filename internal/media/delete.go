package media

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// Delete removes an item, the upscaled copies it holds and their files for good.
func (f *Files) Delete(ctx context.Context, account, id int64) error {
	return f.remove(ctx, account, id, f.db.DeleteMedia)
}

// Retire removes an item, the upscaled copies it holds and their files from view for good, keeping
// what Dream and Taste learnt from them.
func (f *Files) Retire(ctx context.Context, account, id int64) error {
	return f.remove(ctx, account, id, f.db.RetireMedia)
}

func (f *Files) remove(ctx context.Context, account, id int64, drop func(context.Context, int64, int64) ([]string, error)) error {
	f.mu.Lock()
	item, err := f.db.Media(ctx, account, id)
	if err != nil {
		f.mu.Unlock()
		return err
	}
	copies, err := f.db.Upscales(ctx, account, id)
	if err != nil {
		f.mu.Unlock()
		return err
	}
	paths, err := drop(ctx, account, id)
	if err != nil {
		f.mu.Unlock()
		return err
	}
	for _, path := range paths {
		if err := f.cleanBlob(context.WithoutCancel(ctx), path); err != nil {
			slog.Error("remove deleted media blob", "error", err)
		}
	}
	f.mu.Unlock()
	store.MediaDeleted.Publish(f.hub.Publish, account, store.RemovedID{ID: id})
	for _, upscale := range copies {
		store.MediaDeleted.Publish(f.hub.Publish, account, store.RemovedID{ID: upscale.ID})
	}
	// The image an upscaled copy belongs to may now show another copy, or none.
	if item.Action == "upscale" && item.ParentID != nil {
		if parent, err := f.db.Media(ctx, account, *item.ParentID); err == nil {
			store.MediaUpdated.Publish(f.hub.Publish, account, parent)
		}
	}
	return nil
}

// Reap removes the files of deleted media that are left over, hourly.
func (f *Files) Reap(ctx context.Context) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if err := f.reapBlobs(ctx); err != nil && ctx.Err() == nil {
			slog.Error("remove unused media blobs", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (f *Files) reapBlobs(ctx context.Context) error {
	cursor := ""
	var failure error
	for {
		paths, err := f.db.PendingBlobs(ctx, cursor)
		if err != nil || len(paths) == 0 {
			return errors.Join(failure, err)
		}
		for _, path := range paths {
			f.mu.Lock()
			if err := f.cleanBlob(ctx, path); err != nil && failure == nil {
				failure = err
			}
			f.mu.Unlock()
			cursor = path
		}
	}
}
