package queue

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// WaitingForStorage is why every job waits while Studio can't write to its data folder.
const WaitingForStorage = "Waiting for Storage"

// storageError is a finished result Studio couldn't keep though its data folder works. Making it
// again would only meet the same, and it says nothing of the model.
type storageError struct{ err error }

func (e storageError) Error() string { return e.err.Error() }
func (e storageError) Unwrap() error { return e.err }

// storageFault reports a failure of Studio's own to keep a result, as against the generator's.
func storageFault(err error) bool {
	return hasErr[storageError](err) || !hasErr[Permanent](err) && radiance.FileError(err)
}

// keep runs save, a step in keeping active's result, until it works or fails for another reason
// than Studio's storage. While the data folder can't be written it waits for as long as that
// takes, holding all new work (waitsFor); a save that fails though the folder works is tried once
// more for each of saveDelays.
func (q *Queue) keep(ctx context.Context, active *run, save func() error) error {
	for try := 0; ; {
		err := save()
		if err == nil || ctx.Err() != nil || !storageFault(err) {
			return err
		}
		slog.Warn("keep a job's result", "model", active.model, "error", err)
		if back := q.storageBack(); back != nil {
			q.showRunWaits(active, WaitingForStorage)
			if err := awaitStorage(ctx, active, back); err != nil {
				return err
			}
			q.showRunWaits(active, "")
			continue
		}
		if try == len(q.saveDelays) {
			reason := "Studio could not save the finished result"
			if errors.Is(err, media.ErrJoin) {
				reason = media.ErrJoin.Error()
			}
			return storageError{Reason{reason, err}}
		}
		if err := wait(ctx, q.saveDelays[try]); err != nil {
			return err
		}
		try++
	}
}

// storageBack is nil while Studio can write to its data folder. Otherwise it holds new work and
// returns a channel that closes, letting the work go, once the folder can be written again.
func (q *Queue) storageBack() <-chan struct{} {
	err := q.files.Room()
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.storage != nil || err == nil {
		return q.storage
	}
	slog.Error("Studio can't write to its data folder; work waits until it can", "error", err)
	back := make(chan struct{})
	q.storage = back
	// Every waiting job says why.
	q.wg.Go(q.releaseNext)
	q.wg.Go(func() {
		for wait(q.ctx, q.storagePoll) == nil {
			if q.files.Room() != nil {
				continue
			}
			q.mu.Lock()
			q.storage = nil
			q.mu.Unlock()
			close(back)
			q.releaseNext()
			return
		}
	})
	return back
}

// awaitStorage waits for back to close. The wait is Studio's, so the run's deadline doesn't count it.
func awaitStorage(ctx context.Context, active *run, back <-chan struct{}) error {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		active.hear()
		select {
		case <-back:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// showRunWaits shows on a job already sent what it waits for, or clears that when why is empty.
func (q *Queue) showRunWaits(active *run, why string) {
	active.mu.Lock()
	defer active.mu.Unlock()
	job := active.job
	if job.Waiting == why || job.Status != "queued" && job.Status != "running" {
		return
	}
	job.Waiting = why
	if err := q.update(active, job, store.JobProgress); err != nil {
		slog.Warn("show why a run waits", "job", job.ID, "error", err)
	}
}
