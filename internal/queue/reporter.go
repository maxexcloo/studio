package queue

import (
	"context"

	"github.com/maxexcloo/studio/internal/media"
)

type Reporter struct {
	queue *Queue
	run   *run
	batch *media.Batch
}

func (r *Reporter) Progress(progress int) error {
	q := r.queue
	q.mu.Lock()
	defer q.mu.Unlock()
	job := r.run.job
	progress = min(progress, 99)
	if job.Status != "running" || progress <= job.Progress {
		return nil
	}
	job.Progress = progress
	return q.update(r.run, job, "job.progress")
}

func (r *Reporter) Partial(value any) {
	q := r.queue
	q.mu.Lock()
	defer q.mu.Unlock()
	job := r.run.job
	if job.Status == "running" {
		q.hub.Publish(job.AccountID, "job.partial", struct {
			JobID int64 `json:"jobId"`
			Media any   `json:"media"`
		}{job.ID, value})
	}
}

// Submit lets an in-flight request return a cancellable ID even if the user cancels.
func (r *Reporter) Submit(start func(context.Context) (string, error)) (string, error) {
	q := r.queue
	id, err := start(q.ctx)
	if err != nil {
		return "", err
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	job := r.run.job
	job.RadianceID = id
	return id, q.update(r.run, job, "")
}

func (r *Reporter) Save(ctx context.Context, input media.Input) error {
	return r.batch.Add(ctx, input)
}
