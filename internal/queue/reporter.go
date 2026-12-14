package queue

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/media"
)

type Reporter struct {
	queue *Queue
	run   *run
	batch *media.Batch
}

// started moves a job that waits for Radiance to start it to running. The caller holds r.run.mu.
func (r *Reporter) started() error {
	job := r.run.job
	if job.Status != "queued" {
		return nil
	}
	job.Status = "running"
	return r.queue.update(r.run, job, "job.progress")
}

// Loading tells the account's screens that Radiance is loading the model its job waits on.
func (r *Reporter) Loading(model string) {
	r.queue.hub.Publish(r.run.job.AccountID, "model.loading", map[string]string{"model": model})
}

func (r *Reporter) Progress(progress int) error {
	r.run.hear()
	q := r.queue
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	if err := r.started(); err != nil {
		return err
	}
	job := r.run.job
	progress = min(progress, 99)
	if job.Status != "running" || r.run.finishing {
		return nil
	}
	if progress <= job.Progress {
		return nil
	}
	job.Progress = progress
	if time.Since(r.run.saved) < progressEvery {
		r.run.job = job
		q.hub.Publish(job.AccountID, "job.progress", job)
		return nil
	}
	r.run.saved = time.Now()
	return q.update(r.run, job, "job.progress")
}

// progressEvery is how often a run's progress is written; screens hear each step as it comes.
const progressEvery = 5 * time.Second

func (r *Reporter) Partial(index, step int, preview Preview) {
	r.run.hear()
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	if err := r.started(); err != nil {
		slog.Error("start generation job", "id", r.run.job.ID, "error", err)
	}
	job := r.run.job
	if job.Status != "running" || r.run.finishing {
		return
	}
	if r.run.previews == nil {
		r.run.previews = make(map[int]Preview)
	}
	r.run.previews[index] = preview
	r.queue.hub.Publish(job.AccountID, "job.partial", struct {
		Index int    `json:"index"`
		Step  int    `json:"step"`
		URL   string `json:"url"`
	}{index, step, fmt.Sprintf("/api/jobs/%d/previews/%d", job.ID, index)})
}

// Submitted records the job's start and lets the next unpaused job start; Submit calls it once
// the provider has the job. Streaming providers call it just before sending their request.
func (r *Reporter) Submitted() {
	r.run.submitOnce.Do(func() {
		r.run.mu.Lock()
		id := r.run.job.ID
		r.run.mu.Unlock()
		if err := r.queue.db.StartJob(context.WithoutCancel(r.queue.ctx), id); err != nil {
			slog.Error("record generation job start", "id", id, "error", err)
		}
		close(r.run.submitted)
	})
}

// Backlog reports whether more jobs wait to run on the job's model after it while no request on
// another model is in flight, which a model taking every card would wait for.
func (r *Reporter) Backlog(ctx context.Context) (bool, error) {
	r.run.mu.Lock()
	job := r.run.job
	r.run.mu.Unlock()
	if r.queue.otherModelBusy(job) {
		return false, nil
	}
	behind, err := r.queue.db.WaitingBehind(ctx, job.Model, job.ID)
	return behind > 0, err
}

// Yield sends a Dream run back to wait, reporting true, while someone's own work on Radiance runs or
// waits, so Dream asks Radiance for nothing again then; the run returns and goes back in the queue.
func (r *Reporter) Yield(ctx context.Context) (bool, error) {
	q := r.queue
	q.mu.Lock()
	dream, runs := r.run.dream, q.ownWorkRuns()
	q.mu.Unlock()
	if !dream {
		return false, nil
	}
	if !runs {
		waiting, err := q.db.ReleasableAll(ctx)
		if err != nil {
			return false, err
		}
		runs = slices.ContainsFunc(waiting, ownWork)
	}
	if runs {
		r.run.mu.Lock()
		r.run.requeue = true
		r.run.mu.Unlock()
	}
	return runs, nil
}

// Waiting records that Radiance still holds the run in its queue, which the deadline doesn't count.
func (r *Reporter) Waiting() { r.run.hear() }

// Submit lets an in-flight request return a cancellable ID even if the user cancels.
func (r *Reporter) Submit(start func(context.Context) (string, error)) (string, error) {
	defer r.Submitted()
	q := r.queue
	r.run.mu.Lock()
	cancelled := r.run.job.Status == "cancelling"
	r.run.mu.Unlock()
	if cancelled {
		return "", context.Canceled
	}
	ctx := q.ctx
	if r.run.lapsed != nil {
		ctx = r.run.lapsed
	}
	id, err := start(ctx)
	if err != nil {
		return "", err
	}
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	job := r.run.job
	job.RadianceID = id
	return id, q.update(r.run, job, "")
}

// Resubmit reports whether the job may be sent again after Radiance lost it, which it may once.
func (r *Reporter) Resubmit() (bool, error) {
	r.run.mu.Lock()
	id := r.run.job.ID
	r.run.mu.Unlock()
	return r.queue.db.ClaimResubmit(context.WithoutCancel(r.queue.ctx), id)
}

func (r *Reporter) Save(ctx context.Context, input media.Input) error {
	r.run.hear()
	return r.batch.Add(ctx, input)
}
