package media

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

const retention = 30 * 24 * time.Hour

func (f *Files) Trash(ctx context.Context, account, id int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	item, err := f.db.TrashMedia(ctx, account, id)
	if err != nil {
		return err
	}
	f.hub.Publish(account, "media.deleted", item)
	return nil
}

func (f *Files) Restore(ctx context.Context, account, id int64) (store.Media, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	item, err := f.db.RestoreMedia(ctx, account, id, time.Now().Add(-retention).UnixMilli())
	if err == nil {
		f.hub.Publish(account, "media.restored", item)
	}
	return item, err
}

func (f *Files) Purge(ctx context.Context, account, id, cutoff int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	path, err := f.db.PurgeMedia(ctx, account, id, cutoff)
	if err != nil {
		return err
	}
	f.hub.Publish(account, "media.purged", struct {
		ID int64 `json:"id"`
	}{id})
	if err := f.cleanBlob(context.WithoutCancel(ctx), path); err != nil {
		slog.Error("remove purged media blob", "error", err)
	}
	return nil
}

func (f *Files) Reap(ctx context.Context) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if err := f.reapExpired(ctx); err != nil && ctx.Err() == nil {
			slog.Error("purge expired media", "error", err)
		}
		if err := f.reapBlobs(ctx); err != nil && ctx.Err() == nil {
			slog.Error("remove unused media blobs", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-f.wake:
		}
	}
}

func (f *Files) reapExpired(ctx context.Context) error {
	cutoff := time.Now().Add(-retention).UnixMilli()
	for {
		batch, err := f.db.ExpiredMedia(ctx, cutoff)
		if err != nil || len(batch) == 0 {
			return err
		}
		for _, item := range batch {
			if err := f.Purge(ctx, item.AccountID, item.ID, cutoff); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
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
