package rewrites

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Now is a job as it runs, its request rewritten (Rewrite) and its history up to what is sent.
func (r *Rewriter) Now(ctx context.Context, job jobs.Job) (jobs.Job, error) {
	job.History = job.History.Before()
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	// Before the rewrite, which would send it to a text model, and after it, as it may add to it.
	if err := r.fitter.CheckWords(ctx, job.AccountID, job, params); err != nil {
		return job, err
	}
	if r.Rewrite == nil {
		return job, nil
	}
	a, err := r.accounts.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return job, err
	}
	if err := r.fitter.SplitClip(ctx, job, params); err != nil {
		return job, err
	}
	if err := r.Rewrite(asking.ForWork(ctx), a, &job, params); err != nil {
		return job, err
	}
	if err := r.fitter.CheckWords(ctx, job.AccountID, job, params); err != nil {
		return job, err
	}
	if slices.ContainsFunc(jobrequest.ClipParts(params), func(p jobrequest.ClipPart) bool { return p.Prompt == "" }) {
		return job, failures.Permanent{Err: jobrequest.ErrUnwrittenParts}
	}
	if job.History.Began() {
		prompthistory.Note(&job, params, provenance.StepSent, job.Model, "")
	}
	job.Request, err = json.Marshal(params)
	return job, err
}
