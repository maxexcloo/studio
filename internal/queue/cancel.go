package queue

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func (q *Queue) Cancel(ctx context.Context, account, id int64) (jobs.Job, error) {
	return q.cancel(ctx, account, id, false)
}

func (q *Queue) cancel(ctx context.Context, account, id int64, waitingOnly bool) (jobs.Job, error) {
	active := q.activeRun(id)
	if active == nil {
		// A list request can see the queued row while Create is still registering it.
		q.creating.Lock()
		active = q.activeRun(id)
		if active == nil {
			job, err := q.db.Jobs.Job(ctx, account, id)
			if err == nil && !waitingOnly {
				q.clearSettled(ctx, job)
			}
			if err == nil && job.Status == "queued" {
				q.mu.Lock()
				delete(q.expansions, id)
				delete(q.deferred, id)
				q.mu.Unlock()
				job.Status = "cancelled"
				held := &run{job: job}
				err = q.update(held, job, jobs.JobCancelled)
				job = held.job
			}
			q.creating.Unlock()
			return job, err
		}
		q.creating.Unlock()
	}

	active.mu.Lock()
	defer active.mu.Unlock()
	job := active.job
	if job.AccountID != account {
		return jobs.Job{}, sql.ErrNoRows
	}
	if waitingOnly && job.Status != "queued" {
		return job, nil
	}
	// A run that has recorded its failure stays registered while it wraps up.
	if job.Status == "failed" || job.Status == "cancelled" {
		q.clearSettled(ctx, job)
		return job, nil
	}
	if active.finishing {
		return job, failures.ErrFinishing
	}
	switch job.Status {
	case "queued", "running":
		job.Status = "cancelling"
		if err := q.update(active, job, jobs.JobCancelling); err != nil {
			return job, err
		}
		active.previews = nil
		active.cancel()
	}
	return active.job, nil
}

// clearSettled clears a failed or cancelled job from the queue, as stopping a finished job does.
func (q *Queue) clearSettled(ctx context.Context, job jobs.Job) {
	if job.Status != "failed" && job.Status != "cancelled" {
		return
	}
	if n, err := q.db.Jobs.ArchiveJobs(ctx, job.AccountID, []int64{job.ID}); err == nil && n > 0 {
		jobs.QueueCleared.Publish(q.hub.Publish, job.AccountID, jobs.Cleared{Cleared: n})
	}
}

func (q *Queue) cancelRemote(provider Provider, job jobs.Job) error {
	if job.RadianceID == "" {
		return nil
	}
	const attempts = 3
	var err error
	for i := range attempts {
		if i > 0 {
			if err := Sleep(q.ctx, time.Duration(i)*500*time.Millisecond); err != nil {
				return err
			}
		}
		ctx, cancel := context.WithTimeout(q.ctx, 5*time.Second)
		err = provider.Cancel(ctx, job)
		cancel()
		if err == nil {
			return nil
		}
	}
	return fmt.Errorf("could not cancel upstream job after %d attempts: %w", attempts, err)
}
