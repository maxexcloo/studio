package queue

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// AutoRetry has Studio run a failed job again after delay, up to attempts times per job, when the
// failure may not recur. Zero attempts leaves retries to people.
func (q *Queue) AutoRetry(delay time.Duration, attempts int) {
	q.retryMu.Lock()
	defer q.retryMu.Unlock()
	q.delay, q.maximum = delay, attempts
}

// resumeRetries waits out the automatic retries a restart interrupted.
func (q *Queue) resumeRetries() error {
	jobs, err := q.db.RetryingJobs(q.ctx)
	for _, job := range jobs {
		q.wg.Go(func() { q.retryAfter(job, time.Until(time.UnixMilli(job.RetryAt))) })
	}
	return err
}

// scheduleRetry arranges a failed job's automatic retry and returns when it is due, or zero when
// the failure is permanent, the job can't run again or its attempts are spent.
func (q *Queue) scheduleRetry(job store.Job) int64 {
	if !job.Retryable || !job.Temporary {
		return 0
	}
	q.retryMu.Lock()
	delay, maximum := q.delay, q.maximum
	q.retryMu.Unlock()
	if maximum <= 0 {
		return 0
	}
	// Each retry in a lineage waits twice as long as the last, as a model that couldn't load may need a while.
	delay <<= min(job.RetryAttempts, 5)
	due := time.Now().Add(delay)
	attempts, ok, err := q.db.ScheduleRetry(context.WithoutCancel(q.ctx), job.ID, due, maximum)
	if err != nil {
		slog.Warn("schedule a failed job to run again automatically", "job", job.ID, "error", err)
	}
	if !ok {
		return 0
	}
	job.RetryAttempts = attempts
	q.wg.Go(func() { q.retryAfter(job, delay) })
	return due.UnixMilli()
}

func (q *Queue) retryAfter(job store.Job, delay time.Duration) {
	if wait(q.ctx, delay) != nil {
		return
	}
	ctx := context.WithoutCancel(q.ctx)
	err := q.db.SetRetry(ctx, job.ID, 0, job.RetryAttempts)
	if err == nil {
		var account store.Account
		if account, err = q.db.EnabledAccount(ctx, job.AccountID); err == nil {
			// A job a person already retried or cleared is archived, so its claim fails.
			if _, err = q.retry(ctx, account, job.ID, job.RetryAttempts+1); err == nil {
				return
			}
		}
	}
	if errors.Is(err, ErrJobState) {
		return
	}
	slog.Warn("run a failed job again automatically", "job", job.ID, "error", err)
	job.RetryAt = 0
	q.hub.Publish(job.AccountID, "job.failed", job)
}
