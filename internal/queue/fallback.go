package queue

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store"
)

// FallbackProvider moves a job it can't take, such as a cloud job past the account's daily limit,
// to another kind and model before admission. It returns the job unchanged to keep it.
type FallbackProvider interface {
	Fallback(context.Context, store.Account, store.Job) (store.Job, error)
}

func (q *Queue) fallback(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if provider, ok := q.providers[job.Kind].(FallbackProvider); ok {
		return provider.Fallback(ctx, a, job)
	}
	return job, nil
}

// Fallback moves a running job to another kind, model and request, as a cloud provider does when
// the cloud refuses it, and runs it there with this reporter. The job keeps its ID, links and
// results, and resumes on its new provider after a restart.
func (r *Reporter) Fallback(ctx context.Context, kind, model string, request json.RawMessage) error {
	q := r.queue
	provider := q.providers[kind]
	if provider == nil {
		return ErrUnknownKind
	}
	r.run.mu.Lock()
	job := r.run.job
	job.Kind, job.Model, job.Request, job.RadianceID = kind, model, request, ""
	updated, err := q.db.RetargetJob(context.WithoutCancel(q.ctx), job)
	if err == nil {
		updated.Request, updated.Prompt, updated.RequestSummary = job.Request, job.Prompt, job.RequestSummary
		r.run.job = updated
		q.hub.Publish(job.AccountID, "job.progress", updated)
	}
	r.run.mu.Unlock()
	if err != nil {
		return err
	}
	return provider.Run(ctx, updated, r)
}
