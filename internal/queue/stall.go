package queue

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// stallLimits is how long a Radiance run may go without progress once it is executing before
// Studio stops it and retries it once. Work waiting in Radiance's own queue doesn't stall.
var stallLimits = map[string]time.Duration{"image": 10 * time.Minute, "video": 30 * time.Minute}

// watched runs a provider while checking each minute whether the run has stalled.
func (q *Queue) watched(ctx context.Context, active *run, run func() error) error {
	ctx, stop := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if active.stall() {
					return
				}
			}
		}
	}()
	err := run()
	stop()
	<-done
	return err
}

// stall stops a running job that has shown no progress for its kind's limit.
func (r *run) stall() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	limit := stallLimits[r.job.Kind]
	if limit == 0 || r.job.Status != "running" || r.progressAt.IsZero() || time.Since(r.progressAt) < limit {
		return false
	}
	slog.Warn("generation stalled", "job", r.job.ID, "kind", r.job.Kind, "limit", limit)
	r.stalled = limit
	r.previews = nil
	r.cancel()
	return true
}

// stopStalled fails a stalled run once its provider has stopped it, or with why it could not.
// A run without an upstream ID, such as an image stream Studio closed, can't be confirmed stopped,
// so it is abandoned. The caller holds active.mu.
func (q *Queue) stopStalled(active *run, stop error) error {
	job := active.job
	minutes := int(active.stalled / time.Minute)
	job.Status = "failed"
	outcome := "Stopped"
	if job.RadianceID == "" {
		outcome = "Stalled and abandoned"
	}
	switch {
	case stop != nil:
		job.Error = fmt.Sprintf("No progress for %d min, and stopping it failed: %v", minutes, stop)
	case job.Retried:
		job.Error = fmt.Sprintf("%s: no progress for %d min, again after an automatic retry.", outcome, minutes)
	default:
		job.Error = fmt.Sprintf("%s: no progress for %d min.", outcome, minutes)
	}
	return q.update(active, job, "job.failed")
}

// retryStalled submits the one automatic retry of a job that stalled or a restart interrupted,
// through Retry, which archives it.
func (q *Queue) retryStalled(job store.Job) {
	a, err := q.db.EnabledAccount(q.ctx, job.AccountID)
	var retry store.Job
	if err == nil {
		retry, err = q.retry(q.ctx, a, job.ID, true)
	}
	if err != nil {
		slog.Error("retry a stalled generation", "job", job.ID, "error", err)
		return
	}
	slog.Info("retried a stalled generation", "job", job.ID, "retry", retry.ID)
	// The stalled job left the failed list.
	q.hub.Publish(job.AccountID, "queue.cleared", map[string]int64{"cleared": 1})
}
