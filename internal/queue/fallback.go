package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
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
	Fallback(ctx context.Context, a accounts.Account, job jobs.Job, reason string) (jobs.Job, bool)
}

// fallback prepares the local job a cloud job's provider offers in its place.
func (q *Queue) fallback(ctx context.Context, a accounts.Account, job jobs.Job, reason string) (jobs.Job, bool) {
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
	local.EnhanceAddOns, local.SetAside, local.ResultTitle, local.Draft = job.EnhanceAddOns, job.SetAside, job.ResultTitle, job.Draft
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
			params := jobrequest.Params(local.Request)
			jobrequest.Resize(view.cards[model], params)
			trial.Request, _ = json.Marshal(params)
		}
		// The provider gave the reason; the job says where it went with it.
		if moved, ok := q.fits(ctx, a, trial, job.Model); ok {
			return q.Switched(moved, job.Model, moved.Fallback), true
		}
	}
	return job, false
}

// ownModels are the default models for a job, the account's over Studio's, an edit's first, each after
// its uncensored version where the account prefers those.
func (q *Queue) ownModels(ctx context.Context, a accounts.Account, job jobs.Job) []string {
	prefs, err := q.db.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return nil
	}
	work, _, err := q.db.Settings.Work(ctx)
	if err != nil {
		return nil
	}
	if work, err = q.db.Settings.ShownWork(ctx, a, work); err != nil {
		return nil
	}
	versions, err := q.db.Settings.UncensoredVersions(ctx, a)
	if err != nil {
		return nil
	}
	work = work.For(prefs)
	chosen := []string{work.VideoModel}
	if job.Kind != "video" {
		chosen = []string{work.ImageModel}
		if len(job.References) > 0 && prefs.EditModel != nil && *prefs.EditModel != "" {
			chosen = []string{*prefs.EditModel, work.ImageModel}
		}
	}
	var out []string
	for _, model := range chosen {
		// One that names a class, Fast where blank, is Studio's model for it, else left to the closest working one.
		if model = cmp.Or(model, settings.SpeedFast); settings.IsSpeed(model) {
			model = work.OfSpeed(job.Kind, model)
		}
		if version := versions[model]; version != "" {
			out = append(out, version)
		}
		out = append(out, model)
	}
	return out
}

// unenhanced is the Enhance level of an admitted job without one as it is prepared again, since
// naming none takes the account's.
const unenhanced = "off"

// adapts reports whether a job without an Enhance level, moved from another model, has its prompt adapted
// to its new one's guide: a picture's that a writer wrote to the guide of another family, whoever ran it since.
// A person's own words run as they typed them, and a clip's prompt is put in its model's form as it runs.
func (q *Queue) adapts(a accounts.Account, job jobs.Job, from string) bool {
	var prompt string
	_ = json.Unmarshal(jobrequest.Params(job.Request)["prompt"], &prompt)
	if job.Kind != "image" || !job.History.Before().Theirs(prompt) || !a.Access.Features["promptAssistant"] ||
		job.EnhanceAddOns != nil && !slices.Contains(job.EnhanceAddOns, settings.AddOnGuides) {
		return false
	}
	q.mu.Lock()
	view := q.view
	q.mu.Unlock()
	var listed []radiance.Model
	if view != nil {
		listed = slices.Collect(maps.Values(view.cards))
	}
	return radiance.Kin(listed, job.Model)[0] != radiance.Kin(listed, from)[0]
}

// Moved is a job made on another model than its prompt was written for, saying so and why, its prompt
// adapted to the new one's guide as one that moves after a failure has.
func (q *Queue) Moved(a accounts.Account, job jobs.Job, from, why string) jobs.Job {
	if job.Enhance == "" && q.adapts(a, job, from) {
		job.Enhance = settings.EnhanceGuides
	}
	return q.Switched(job, from, why)
}

// fits prepares a job moved from another model as admission prepares any job, so the model's Library
// defaults apply, and reports whether the model can take it.
func (q *Queue) fits(ctx context.Context, a accounts.Account, job jobs.Job, from string) (jobs.Job, bool) {
	if job.Enhance == "" {
		job.Enhance = unenhanced
		if q.adapts(a, job, from) {
			job.Enhance = settings.EnhanceGuides
		}
	}
	moved, err := q.prepare(jobrequest.WithMoving(ctx), a, job, 0)
	if err != nil {
		return job, false
	}
	// An image model that doesn't edit would make a picture from the prompt alone.
	if moved.Kind == "image" && len(moved.References) > 0 {
		card, _, err := jobrequest.KnownCard(ctx, q.db, moved.Model)
		if err != nil || !card.Capabilities.ImageEdit {
			return job, false
		}
	}
	// Radiance refuses a negative prompt on a video model that runs unguided, so one is kept only
	// where the model's defaults guide it.
	if params := jobrequest.Params(moved.Request); moved.Kind == "video" && params["negative_prompt"] != nil {
		var guidance float64
		if _ = json.Unmarshal(params["guidance_scale"], &guidance); !capability.Guided(radiance.Model{}, guidance) {
			delete(params, "negative_prompt")
			moved.Request, _ = json.Marshal(params)
			prompt, _ := prompthistory.Words(params)
			moved.History = moved.History.With(provenance.PromptStep{Step: provenance.StepSkipped,
				Detail: "Negative prompt left out, as this model runs without one", Prompt: prompt})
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
func (r *Reporter) Fallback(ctx context.Context, job jobs.Job, reason string) (bool, error) {
	q := r.queue
	a, err := q.db.Accounts.EnabledAccount(ctx, job.AccountID)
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
	updated, err := q.db.Jobs.RetargetJob(context.WithoutCancel(q.ctx), moved)
	if err != nil {
		return true, err
	}
	r.run.job, r.run.requeue = updated, true
	jobs.JobFallback.Publish(q.hub.Publish, job.AccountID, updated)
	return true, errMoved
}
