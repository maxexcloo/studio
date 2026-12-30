package media

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Delete removes an item, the upscaled copies it holds and their files for good.
func (f *Files) Delete(ctx context.Context, account, id int64) error {
	return f.remove(ctx, account, id, f.db.Items.DeleteMedia)
}

// deleteBatch is how many items one write deletes, so a large selection never holds the database long.
const deleteBatch = 25

// DeleteAll is Delete for each of ids, a batch to a write, giving what went wrong by item. One already
// gone fails with sql.ErrNoRows. A batch that fails is tried again an item at a time, so one item
// can't keep the rest.
func (f *Files) DeleteAll(ctx context.Context, account int64, ids []int64) map[int64]error {
	failed := map[int64]error{}
	for batch := range slices.Chunk(ids, deleteBatch) {
		missing, err := f.removeEach(ctx, account, batch)
		for _, id := range batch {
			switch {
			case err != nil:
				if err := f.Delete(ctx, account, id); err != nil {
					failed[id] = err
				}
			case slices.Contains(missing, id):
				failed[id] = sql.ErrNoRows
			}
		}
	}
	return failed
}

// removeEach deletes items in one write, giving those there were none of.
func (f *Files) removeEach(ctx context.Context, account int64, ids []int64) (missing []int64, err error) {
	listed, err := f.db.Items.MediaByID(ctx, account, ids)
	if err != nil {
		return nil, err
	}
	f.mu.Lock()
	deleted, err := f.db.Items.DeleteMediaAll(ctx, account, ids)
	if err != nil {
		f.mu.Unlock()
		return nil, err
	}
	for _, m := range deleted {
		f.cleanDeleted(ctx, m.Path)
	}
	f.mu.Unlock()
	gone := make(map[int64]bool, len(deleted))
	for _, m := range deleted {
		gone[m.ID] = true
		items.MediaDeleted.Publish(f.hub.Publish, account, events.RemovedID{ID: m.ID})
	}
	parents := map[int64]bool{}
	for _, id := range ids {
		if !gone[id] {
			missing = append(missing, id)
		} else if item := listed[id]; item.Action == "upscale" && item.ParentID != nil && !gone[*item.ParentID] && !parents[*item.ParentID] {
			parents[*item.ParentID] = true
			f.showParent(ctx, account, item)
		}
	}
	return missing, nil
}

// cleanDeleted removes a deleted item's files; what it can't, Reap does.
func (f *Files) cleanDeleted(ctx context.Context, path string) {
	if err := f.cleanBlob(context.WithoutCancel(ctx), path); err != nil {
		slog.Error("remove deleted media blob", "error", err)
	}
}

// showParent tells pages of the image a deleted upscaled copy belonged to, which may now show another
// copy, or none.
func (f *Files) showParent(ctx context.Context, account int64, item items.Media) {
	if item.Action == "upscale" && item.ParentID != nil {
		if parent, err := f.db.Items.Media(ctx, account, *item.ParentID); err == nil {
			items.MediaUpdated.Publish(f.hub.Publish, account, parent)
		}
	}
}

// Retire removes an item, the upscaled copies it holds and their files from view for good, keeping
// what Dream and Taste learnt from them.
func (f *Files) Retire(ctx context.Context, account, id int64) error {
	return f.remove(ctx, account, id, f.db.Items.RetireMedia)
}

func (f *Files) remove(ctx context.Context, account, id int64, drop func(context.Context, int64, int64) ([]string, error)) error {
	item, err := f.db.Items.Media(ctx, account, id)
	if err != nil {
		return err
	}
	f.mu.Lock()
	copies, err := f.db.Items.Upscales(ctx, account, id)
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
		f.cleanDeleted(ctx, path)
	}
	f.mu.Unlock()
	items.MediaDeleted.Publish(f.hub.Publish, account, events.RemovedID{ID: id})
	for _, upscale := range copies {
		items.MediaDeleted.Publish(f.hub.Publish, account, events.RemovedID{ID: upscale.ID})
	}
	f.showParent(ctx, account, item)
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
		paths, err := f.db.Items.PendingBlobs(ctx, cursor)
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
