package queue

import (
	"context"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// FallbackLimit is why admission moves a cloud job past the account's daily limit; a provider
// names its own reasons for refusals while running.
const FallbackLimit = "limit"

// FallbackAsked is a person asking to make a failed cloud job again locally (RunLocally).
const FallbackAsked = "asked"

// FallbackProvider offers the local job that can take a cloud job's place, for the given reason,
// when its settings name a local model the account may use.
type FallbackProvider interface {
	Fallback(ctx context.Context, a store.Account, job store.Job, reason string) (store.Job, bool)
}

// fallback prepares the local job a cloud job's provider offers in its place.
func (q *Queue) fallback(ctx context.Context, a store.Account, job store.Job, reason string) (store.Job, bool) {
	provider, ok := q.providers[job.Route()].(FallbackProvider)
	if !ok {
		return job, false
	}
	local, ok := provider.Fallback(ctx, a, job, reason)
	if !ok || q.providers[local.Route()] == nil {
		return job, false
	}
	local.RetryAttempts = job.RetryAttempts
	return q.fits(ctx, a, local)
}

// fits prepares a job moved to another model as admission prepares any job, so the model's Library
// defaults apply, and reports whether the model can take it.
func (q *Queue) fits(ctx context.Context, a store.Account, job store.Job) (store.Job, bool) {
	moved, err := q.prepare(ctx, a, job)
	if err != nil {
		return job, false
	}
	// An image model that doesn't edit would make a picture from the prompt alone.
	if moved.Kind == "image" && len(moved.References) > 0 {
		card, _, err := q.knownCard(ctx, moved.Model)
		if err != nil || !card.Capabilities.ImageEdit {
			return job, false
		}
	}
	return moved, true
}

// errFellBack stands for the cloud's refusal in its performance sample.
var errFellBack = errors.New("the cloud refused the job")

// Fallback moves a running cloud job the cloud refused to its local fallback and runs it there
// with this reporter. The job keeps its ID, links and results, and resumes on its new provider
// after a restart. It reports false when there is no fallback, leaving the job to fail.
func (r *Reporter) Fallback(ctx context.Context, job store.Job, reason string) (bool, error) {
	q := r.queue
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return false, err
	}
	local, ok := q.fallback(ctx, a, job, reason)
	if !ok {
		return false, nil
	}
	r.run.mu.Lock()
	q.sample(r.run, errFellBack)
	r.run.sent = time.Time{}
	moved := r.run.job
	moved.Kind, moved.Provider, moved.Model, moved.Request, moved.Enhance, moved.Fallback = local.Kind, local.Provider, local.Model,
		local.Request, local.Enhance, local.Fallback
	updated, err := q.db.RetargetJob(context.WithoutCancel(q.ctx), moved)
	if err == nil {
		r.run.job = updated
		q.hub.Publish(job.AccountID, "job.fallback", updated)
	}
	r.run.mu.Unlock()
	if err != nil {
		return true, err
	}
	if updated, err = q.withReferences(ctx, updated); err != nil {
		return true, err
	}
	return true, q.providers[updated.Route()].Run(ctx, updated, r)
}
