package media

import (
	"context"
	"github.com/maxexcloo/studio/internal/store"
)

func (f *Files) Import(ctx context.Context, key, legacyID string, input Input) (int64, error) {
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
	previous, err := f.db.ImportMedia(ctx, key, legacyID, &item.record)
	if err != nil {
		_ = f.cleanBlob(context.WithoutCancel(ctx), item.record.Path)
		return 0, err
	}
	if previous != "" && previous != item.record.Path {
		if err := f.cleanBlob(ctx, previous); err != nil {
			return item.record.ID, err
		}
	}
	return item.record.ID, nil
}

func (f *Files) Ingest(ctx context.Context, key string, input Input) (store.Media, error) {
	batch, err := f.NewBatch()
	if err != nil {
		input.Body.Close()
		return store.Media{}, err
	}
	defer batch.Close()
	if err := batch.Add(ctx, input); err != nil {
		return store.Media{}, err
	}
	item := batch.items[0]
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.installPending(ctx, batch, []store.Media{item.record}); err != nil {
		return store.Media{}, err
	}
	record := item.record
	created, err := f.db.IngestMedia(ctx, key, &record)
	if err != nil || !created {
		_ = f.cleanBlob(context.WithoutCancel(ctx), item.record.Path)
		return record, err
	}
	f.hub.Publish(record.AccountID, "media.created", record)
	return record, nil
}
