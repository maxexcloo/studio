package media

import (
	"context"
	"errors"
	"log/slog"
	"time"
)

// Delete removes an item, the upscaled copy it holds and their files for good.
func (f *Files) Delete(ctx context.Context, account, id int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	paths, err := f.db.DeleteMedia(ctx, account, id)
	if err != nil {
		return err
	}
	f.hub.Publish(account, "media.deleted", struct {
		ID int64 `json:"id"`
	}{id})
	for _, path := range paths {
		if err := f.cleanBlob(context.WithoutCancel(ctx), path); err != nil {
			slog.Error("remove deleted media blob", "error", err)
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
