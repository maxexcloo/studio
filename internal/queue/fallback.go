package queue

import (
	"context"

	"github.com/maxexcloo/studio/internal/store"
)

// FallbackLimit is why admission moves a cloud job past the account's daily limit; a provider
// names its own reasons for refusals while running.
const FallbackLimit = "limit"

// FallbackProvider offers the local job that can take a cloud job's place, for the given reason,
// when its settings name a local model the account may use.
type FallbackProvider interface {
	Fallback(ctx context.Context, a store.Account, job store.Job, reason string) (store.Job, bool)
}

// fallback prepares a job's local fallback as admission prepares any job, so the local model's
// Library defaults apply.
func (q *Queue) fallback(ctx context.Context, a store.Account, job store.Job, reason string) (store.Job, bool) {
	provider, ok := q.providers[job.Route()].(FallbackProvider)
	if !ok {
		return job, false
	}
	local, ok := provider.Fallback(ctx, a, job, reason)
	if !ok || q.providers[local.Route()] == nil {
		return job, false
	}
	local, err := q.prepare(ctx, a, local)
	return local, err == nil
}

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
	moved := r.run.job
	moved.Kind, moved.Provider, moved.Model, moved.Request, moved.RadianceID = local.Kind, local.Provider, local.Model, local.Request, ""
	updated, err := q.db.RetargetJob(context.WithoutCancel(q.ctx), moved)
	if err == nil {
		updated.Request, updated.Prompt, updated.RequestSummary = moved.Request, moved.Prompt, moved.RequestSummary
		r.run.job = updated
		q.hub.Publish(job.AccountID, "job.fallback", updated)
	}
	r.run.mu.Unlock()
	if err != nil {
		return true, err
	}
	return true, q.providers[updated.Route()].Run(ctx, updated, r)
}
