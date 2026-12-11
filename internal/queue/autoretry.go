package queue

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// AutoRetry has Studio run a failed job again after delay, up to attempts times per job, when the
// failure may not recur. Zero attempts leaves retries to people.
func (q *Queue) AutoRetry(delay time.Duration, attempts int) {
	q.retryMu.Lock()
	defer q.retryMu.Unlock()
	q.delay, q.maximum = delay, attempts
}

// Scheduled marks the failed jobs whose automatic retry is waiting.
func (q *Queue) Scheduled(jobs ...*store.Job) {
	q.retryMu.Lock()
	defer q.retryMu.Unlock()
	for _, job := range jobs {
		job.RetryAt = q.retries[job.ID]
	}
}

// scheduleRetry arranges a failed job's automatic retry and returns when it is due, or zero when
// the failure is permanent, the job can't run again or its attempts are spent.
func (q *Queue) scheduleRetry(job store.Job, cause error) int64 {
	q.retryMu.Lock()
	defer q.retryMu.Unlock()
	if !job.Retryable || !radiance.Temporary(cause) && !errors.Is(cause, errStalled) || q.attempts[job.ID] >= q.maximum {
		delete(q.attempts, job.ID)
		return 0
	}
	due := time.Now().Add(q.delay)
	q.retries[job.ID] = due.UnixMilli()
	q.wg.Go(func() { q.retryAfter(job, q.delay) })
	return due.UnixMilli()
}

func (q *Queue) retryAfter(job store.Job, delay time.Duration) {
	if wait(q.ctx, delay) != nil {
		return
	}
	ctx := context.WithoutCancel(q.ctx)
	// Held until the new job is recorded, so a quick failure of it finds its attempt count.
	q.retryMu.Lock()
	defer q.retryMu.Unlock()
	delete(q.retries, job.ID)
	used := q.attempts[job.ID]
	delete(q.attempts, job.ID)
	account, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err == nil {
		var next store.Job
		// A job a person already retried or cleared is archived, so its claim fails.
		if next, err = q.Retry(ctx, account, job.ID); err == nil {
			q.attempts[next.ID] = used + 1
			if state, err := q.db.QueueState(ctx, job.AccountID); err == nil {
				q.hub.Publish(job.AccountID, "queue.state", state)
			}
			return
		}
	}
	if errors.Is(err, ErrJobState) {
		return
	}
	slog.Warn("run a failed job again automatically", "job", job.ID, "error", err)
	job.RetryAt = 0
	q.hub.Publish(job.AccountID, "job.failed", job)
}
