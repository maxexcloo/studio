package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"maps"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// FallbackAsked is a person asking to make a failed cloud job again locally (RunLocally).
const FallbackAsked = "asked"

// FallbackRefused is the cloud refusing a job's content. Whoever started it, the job runs on a
// local model, as one asked for again locally does: the one the cloud model's Library record
// names, else the account's or Studio's own default for its kind, else the closest working local
// model that can take it.
const FallbackRefused = "moderation"

// FallbackProvider offers the local job that can take a cloud job's place, for the given reason;
// the queue picks its model.
type FallbackProvider interface {
	Fallback(ctx context.Context, a store.Account, job store.Job, reason string) (store.Job, bool)
}

// fallback prepares the local job a cloud job's provider offers in its place.
func (q *Queue) fallback(ctx context.Context, a store.Account, job store.Job, reason string) (store.Job, bool) {
	provider, ok := q.providers[job.Route()].(FallbackProvider)
	// A comparison's side keeps its model, as another's results would answer a different question.
	if !ok || job.Origin == "compare" {
		return job, false
	}
	local, ok := provider.Fallback(ctx, a, job, reason)
	if !ok || q.providers[local.Route()] == nil {
		return job, false
	}
	local.RetryAttempts = job.RetryAttempts
	local.EnhanceAddOns, local.ResultTitle, local.Draft = job.EnhanceAddOns, job.ResultTitle, job.Draft
	local.History = job.History.Before()
	// The model the cloud model's Library record names, then the account's and Studio's own
	// defaults, then the closest working model.
	models := append([]string{local.Model}, q.ownModels(ctx, a, local)...)
	models = append(models, q.Nearest(ctx, local.Kind, "")...)
	q.mu.Lock()
	paused, view := maps.Clone(q.paused), q.view
	q.mu.Unlock()
	for _, model := range models {
		if model == "" || !paused[model].IsZero() {
			continue
		}
		trial := local
		trial.Model = model
		if view != nil {
			params := requestParams(local.Request)
			resize(view.cards[model], params)
			trial.Request, _ = json.Marshal(params)
		}
		// The provider gave the reason; the job says where it went with it.
		if moved, ok := q.fits(ctx, a, trial); ok {
			return q.Switched(moved, job.Model, moved.Fallback), true
		}
	}
	return job, false
}

// ownModels are the default models for a job, the account's over Studio's, an edit's first, and the
// uncensored ones first of all where the account may use them.
func (q *Queue) ownModels(ctx context.Context, a store.Account, job store.Job) []string {
	prefs, err := q.db.Preferences(ctx, a.ID)
	if err != nil {
		return nil
	}
	work, _, err := q.db.Work(ctx)
	if err != nil {
		return nil
	}
	work = a.ShownWork(work.For(prefs))
	var out []string
	// With the uncensored models first, then the standard ones alone, as one that can't run gives way.
	for _, work := range []store.WorkDefaults{work.Prefer(func(string, string) bool { return true }), work} {
		// A default that names a class is the model chosen for it, else left to the closest working one.
		own := func(kind, model string) string {
			if store.IsSpeed(model) {
				return work.OfSpeed(kind, model)
			}
			return model
		}
		switch {
		case job.Kind == "video":
			out = append(out, own("video", work.VideoModel))
			continue
		case len(job.References) > 0 && prefs.EditModel != nil:
			out = append(out, own("image", *prefs.EditModel))
		}
		out = append(out, own("image", work.ImageModel))
	}
	return out
}

// unenhanced is the Enhance level of an admitted job without one as it is prepared again, since
// naming none takes the account's.
const unenhanced = "off"

// fits prepares a job moved to another model as admission prepares any job, so the model's Library
// defaults apply, and reports whether the model can take it.
func (q *Queue) fits(ctx context.Context, a store.Account, job store.Job) (store.Job, bool) {
	job.Enhance = cmp.Or(job.Enhance, unenhanced)
	moved, err := q.prepare(context.WithValue(ctx, movingKey{}, true), a, job, 0)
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
	// Radiance refuses a negative prompt on a video model that runs unguided, so one is kept only
	// where the model's defaults guide it.
	if params := requestParams(moved.Request); moved.Kind == "video" && params["negative_prompt"] != nil {
		var guidance float64
		if _ = json.Unmarshal(params["guidance_scale"], &guidance); !guided(radiance.Model{}, guidance) {
			delete(params, "negative_prompt")
			moved.Request, _ = json.Marshal(params)
		}
	}
	return moved, true
}

// errFellBack stands for the cloud's refusal in its performance sample.
var errFellBack = errors.New("the cloud refused the job")

// errMoved ends a cloud run whose job moved to a local model.
var errMoved = errors.New("the job moved to a local model")

// Fallback moves a running cloud job the cloud refused to its local fallback and puts it back to
// wait, so it starts as any local job does, in its model's turn. The job keeps its ID and links,
// and resumes on its new provider after a restart. It reports false when there is no fallback,
// leaving the job to fail; the provider returns the error of a job that moved.
func (r *Reporter) Fallback(ctx context.Context, job store.Job, reason string) (bool, error) {
	q := r.queue
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return false, err
	}
	// It moves with the prompt as asked, which its new model's run expands for itself.
	r.run.mu.Lock()
	job.Request, job.History = r.run.job.Request, r.run.job.History
	r.run.mu.Unlock()
	local, ok := q.fallback(ctx, a, job, reason)
	if !ok {
		return false, nil
	}
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	if r.run.job.Status == "cancelling" {
		return false, context.Canceled
	}
	q.sample(r.run, errFellBack)
	moved := r.run.job
	moved.Kind, moved.Provider, moved.Model, moved.Request, moved.Enhance, moved.EnhanceAddOns, moved.Fallback, moved.History = local.Kind, local.Provider, local.Model,
		local.Request, local.Enhance, local.EnhanceAddOns, local.Fallback, local.History
	updated, err := q.db.RetargetJob(context.WithoutCancel(q.ctx), moved)
	if err != nil {
		return true, err
	}
	r.run.job, r.run.requeue = updated, true
	store.JobFallback.Publish(q.hub.Publish, job.AccountID, updated)
	return true, errMoved
}
