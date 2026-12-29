package queue

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// Permanent marks a failure no rerun gets past, such as a prompt a provider's moderation refused.
type Permanent struct{ Err error }

func (e Permanent) Error() string { return e.Err.Error() }
func (e Permanent) Unwrap() error { return e.Err }

// permanent reports the failures Studio never runs again by itself, as they would only recur: a
// prompt a provider refused or a source it can't read (Permanent), a result Studio couldn't keep,
// and a request Studio or the generator refused as asked. Every other failure runs again.
func permanent(err error) bool {
	status := 0
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status = response.Status
	} else if response, ok := errors.AsType[*remote.Error](err); ok {
		// The cloud's, whose moderation refusals its provider has already moved to a local model.
		status = response.Status
	}
	return hasErr[Permanent](err) || storageFault(err) || Refusal(err) ||
		status == http.StatusBadRequest || status == http.StatusRequestEntityTooLarge || status == http.StatusUnprocessableEntity
}

// unserved reports a request Radiance refused because it serves no such model or the model doesn't
// make what was asked, which no retry on that model gets past.
func unserved(job store.Job, err error) bool {
	response, ok := errors.AsType[*radiance.HTTPError](err)
	return ok && (response.Status == http.StatusNotFound || response.Status == http.StatusNotImplemented) && paced(job) && job.RadianceID == ""
}

// unloaded reports a run that ended because its model couldn't load, however often it was asked for.
func unloaded(err error) bool {
	held, ok := errors.AsType[HeldError](err)
	response, answered := errors.AsType[*radiance.HTTPError](err)
	return memoryWait(err) || ok && held.Failed || answered && radiance.LoadFailure(response.Code) != ""
}

// movable reports whether another working model can take a failed job as it was asked.
func (q *Queue) movable(job store.Job) bool {
	a, err := q.db.EnabledAccount(q.ctx, job.AccountID)
	if err != nil {
		return false
	}
	// A finished run's job carries no request.
	if job, err = q.db.JobRequest(q.ctx, job.AccountID, job.ID); err != nil {
		return false
	}
	_, ok := q.Closest(q.ctx, a, again(job), nil)
	return ok
}

// errNoSwitch says no other model can take a job whose retries on its own are spent.
var errNoSwitch = errors.New("no other model can take this job")

// tuned are the request settings chosen for one model, which a job leaves behind when it switches
// so the new model's defaults apply.
var tuned = []string{"guidance_scale", "latent_upscale", "mask_feather", "num_inference_steps", "rebalance", "sampler", "scheduler",
	"strength", "true_cfg_scale", "upscale_refine_steps"}

// AutoRetry has Studio run a failed job again after delay, which doubles each time, up to attempts
// times, then once more on the closest working model, which gets as many retries; a job whose
// model couldn't load switches at once. Zero attempts leaves retries to people.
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
// the failure is permanent, the job can't run again or its attempts are spent, or where only a
// switch is left for a prompt left Unwritten, which another model wouldn't help. A lineage's
// attempts count its retries on the first model up to the maximum, then its switch and its retries
// on the model it switched to.
func (q *Queue) scheduleRetry(job store.Job, cause error) int64 {
	if !job.Retryable || !job.Temporary {
		return 0
	}
	q.retryMu.Lock()
	delay, maximum := q.delay, q.maximum
	q.retryMu.Unlock()
	if maximum <= 0 || job.RetryAttempts > 2*maximum {
		return 0
	}
	// A model Radiance doesn't serve, or couldn't load however often the run asked while another
	// could take the job, goes straight to that one: asking again would only have Radiance unload
	// other models to fail the same load.
	if job.RetryAttempts < maximum && (unserved(job, cause) || unloaded(cause) && q.movable(job)) {
		job.RetryAttempts = maximum
	}
	if job.RetryAttempts == maximum && hasErr[Unwritten](cause) {
		return 0
	}
	if job.RetryAttempts == maximum {
		// Another model has nothing to wait for.
		delay = 0
	} else {
		// Each retry on a model waits twice as long as the last, as a model that couldn't load may need a while.
		delay <<= min(job.RetryAttempts%(maximum+1), 5)
	}
	due := time.Now().Add(delay)
	if err := q.db.SetRetry(context.WithoutCancel(q.ctx), job.ID, due.UnixMilli(), job.RetryAttempts); err != nil {
		slog.Warn("schedule a failed job to run again automatically", "job", job.ID, "error", err)
		return 0
	}
	q.wg.Go(func() { q.retryAfter(job, delay) })
	return due.UnixMilli()
}

func (q *Queue) retryAfter(job store.Job, delay time.Duration) {
	if wait(q.ctx, delay) != nil {
		return
	}
	q.retryMu.Lock()
	switches := q.maximum > 0 && job.RetryAttempts == q.maximum
	q.retryMu.Unlock()
	ctx := context.WithoutCancel(q.ctx)
	err := q.db.SetRetry(ctx, job.ID, 0, job.RetryAttempts)
	if err == nil {
		var account store.Account
		if account, err = q.db.EnabledAccount(ctx, job.AccountID); err == nil {
			// A job a person already retried or cleared is archived, so its claim fails.
			if _, err = q.retry(ctx, account, job.ID, job.RetryAttempts+1, switches); err == nil {
				return
			}
		}
	}
	if errors.Is(err, ErrJobState) || errors.Is(err, sql.ErrNoRows) {
		return
	}
	if !errors.Is(err, errNoSwitch) {
		slog.Warn("run a failed job again automatically", "job", job.ID, "error", err)
	}
	job.RetryAt = 0
	store.JobFailed.Publish(q.hub.Publish, job.AccountID, job)
}

// Closest moves a job to the working model nearest its own that can take it: a cloud job's local
// fallback, else a Radiance model of its family, then any of its kind, a resident one first. It
// skips a model paused after repeated failures or that failed to load, keeps the job's LoRAs within
// its family, fits its size to the model and says on the job where it went. Any allowed models are
// the only Radiance ones it may move a Radiance job to.
func (q *Queue) Closest(ctx context.Context, a store.Account, job store.Job, allowed []string) (store.Job, bool) {
	if _, cloud := q.providers[job.Route()].(FallbackProvider); cloud {
		// The provider says why it ran locally.
		return q.fallback(ctx, a, job, FallbackAsked)
	}
	var request map[string]json.RawMessage
	if !paced(job) || json.Unmarshal(job.Request, &request) != nil {
		return job, false
	}
	candidates, related := q.nearest(ctx, job.Kind, job.Model)
	for _, key := range tuned {
		delete(request, key)
	}
	for _, card := range candidates {
		if len(allowed) > 0 && !slices.Contains(allowed, card.ID) {
			continue
		}
		moved := job
		moved.Model = card.ID
		params := maps.Clone(request)
		if !related(card) {
			delete(params, "lora")
			delete(params, "loras")
			moved.LoRATriggers = nil
		}
		resize(card, params)
		moved.Request, _ = json.Marshal(params)
		if moved, ok := q.fits(ctx, a, moved); ok {
			return q.Switched(moved, job.Model, AfterFailure), true
		}
	}
	return job, false
}

// nearest ranks the working Radiance models of a kind that could stand in for model, and tells
// which share its family: its family's first, a resident one first, then those with the fewest
// failures in a row, skipping pool members,
// children, a model paused after repeated failures or that failed to load, and one turned off
// or that no administrator has reviewed.
func (q *Queue) nearest(ctx context.Context, kind, model string) ([]radiance.Model, func(radiance.Model) bool) {
	q.ensureFleet(ctx)
	q.mu.Lock()
	view, paused, streaks := q.view, maps.Clone(q.paused), maps.Clone(q.streaks)
	q.mu.Unlock()
	if view == nil {
		return nil, func(radiance.Model) bool { return false }
	}
	// A pool's member takes only requests that name it.
	members := map[string]bool{}
	for _, card := range view.cards {
		for _, id := range card.Pool {
			members[id] = true
		}
	}
	// Without the Library to read, no model is held back as unreviewed or off.
	withheld, _ := q.db.Withheld(ctx, "models")
	family := view.cards[model].Metadata.FamilyName
	related := func(card radiance.Model) bool { return family != "" && card.Metadata.FamilyName == family }
	var candidates []radiance.Model
	for id, card := range view.cards {
		_, held := paused[id]
		if id != model && card.Parent == "" && !members[id] && !held && !withheld[id] && card.State != "failed" && ModelCapabilities(card).Kind == kind {
			candidates = append(candidates, card)
		}
	}
	slices.SortFunc(candidates, func(x, y radiance.Model) int {
		rank := func(m radiance.Model) int {
			switch {
			case related(m) && m.State == "resident":
				return 0
			case related(m):
				return 1
			case m.State == "resident":
				return 2
			}
			return 3
		}
		return cmp.Or(cmp.Compare(rank(x), rank(y)), cmp.Compare(streaks[x.ID], streaks[y.ID]), cmp.Compare(x.ID, y.ID))
	})
	return candidates, related
}

// Nearest lists the working Radiance models of a kind that could stand in for model, nearest first.
func (q *Queue) Nearest(ctx context.Context, kind, model string) []string {
	candidates, _ := q.nearest(ctx, kind, model)
	ids := make([]string, len(candidates))
	for i, card := range candidates {
		ids[i] = card.ID
	}
	return ids
}

// Switched says on a job which model it switched from, by the name its card gives it, and why:
// "Switched from Flux 2 after a failure". Its own model shows beside it. Without from, as for a
// default no longer served, it says which model it switched to.
func (q *Queue) Switched(job store.Job, from, why string) store.Job {
	said := "Switched to " + q.modelName(job.Model)
	if from != "" {
		said = "Switched from " + q.modelName(from)
	}
	job.Fallback = strings.TrimSpace(said + " " + why)
	job.History = job.History.With(store.PromptStep{Step: store.StepSwitched, Model: job.Model, Detail: job.Fallback})
	return job
}

// Why a job switched model, as Switched says it; none names a provider.
const (
	AfterFailure = "after a failure"
	AfterRefusal = "after a refusal"
	AtCloudLimit = "at the cloud limit"
)

// HitCloudLimit reports whether a job left the cloud for a local model at the cloud's limit.
func HitCloudLimit(job store.Job) bool {
	return strings.HasSuffix(job.Fallback, AtCloudLimit)
}
