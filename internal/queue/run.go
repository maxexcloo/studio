package queue

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/rewrites"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/wording"
)

type run struct {
	// paced, dream, own, model and member (the pool member it runs on, place) are the job's as it
	// launched, readable under q.mu alone; paced clears once Radiance has finished the request,
	// while Studio still saves its results.
	paced bool
	// resting, guarded by q.mu, says the run waits to be sent again once its model may find memory
	// (Reporter.Rest), so other models' work needn't wait for it.
	resting    bool
	dream      bool
	own        bool
	model      string
	member     string
	route      string
	cancel     context.CancelFunc
	done       chan struct{}
	submitOnce sync.Once
	submitted  chan struct{}

	mu  sync.Mutex
	job jobs.Job
	// sent is when the job's current provider had its request, for sample.
	sent time.Time
	// rewritten is its request as rewritten ahead, nil for one rewritten as it runs.
	rewritten *rewrites.Rewritten
	finishing bool
	// requeue stops a request and puts it back to wait: Dream's, which a person's work needs the
	// GPUs for, a video Radiance hasn't started while an image waits, one whose pool member can't
	// load (Sidestep), or one not sent when Studio's storage failed.
	requeue  bool
	previews map[int]Preview
	// stepped is when the run's progress was last sent between saves, and shown when each tile's
	// preview was, so screens hear at most one of each every stepEvery.
	stepped time.Time
	shown   map[int]time.Time
	// timedOut is set when the run went its kind's deadline without a word from Radiance.
	timedOut bool
	// saved is when the run's progress was last written, which happens at most every progressEvery.
	saved time.Time
	// heard is when Radiance last reported on the run, in Unix nanoseconds.
	heard atomic.Int64
	// kept, when set, drops the generator's copy of the result once Studio has kept it.
	kept func(context.Context) error
	// lapsed ends once the run goes its deadline without a word from Radiance, or Studio stops; a
	// submit outlives a cancel, to learn the ID to cancel, but not the deadline.
	lapsed context.Context
}

func (r *run) hear() { r.heard.Store(time.Now().UnixNano()) }

// deadlines are how long a run may go without a word from Radiance, waiting in its queue
// included, before Studio stops it. Radiance restarts a stalled device and refuses a load it
// can't make in time, so these only catch a run lost outright.
var deadlines = map[string]time.Duration{
	"image":   time.Hour,
	"video":   3 * time.Hour,
	"upscale": 3 * time.Hour,
	"audio":   time.Hour,
}

// EventProvider marks a provider whose request waits in Radiance's own queue until its stream's
// first event, so its job stays queued until then (Reporter.started).
type EventProvider interface{ StartsOnEvent() }

func (q *Queue) start(active *run) (jobs.Job, error) {
	active.mu.Lock()
	defer active.mu.Unlock()
	job := active.job
	_, waits := q.providers[job.Route()].(EventProvider)
	// Why a job waited to be sent, such as for another model to finish, ends as it goes.
	sent := job.Status == "queued" && job.RadianceID == "" && job.Waiting != ""
	if job.Status == "queued" && !waits {
		job.Status, sent = "running", true
	}
	if sent {
		job.Waiting = ""
		if err := q.update(active, job, jobs.JobProgress); err != nil {
			return job, err
		}
	}
	return active.job, nil
}

// runWithin runs a provider until it finishes or goes its kind's deadline without a word from Radiance.
func (q *Queue) runWithin(ctx context.Context, active *run, provider Provider, job jobs.Job, reporter *Reporter) error {
	limit := deadlines[job.Route()]
	if limit == 0 {
		return provider.Run(ctx, job, reporter)
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	lapsed, lapse := context.WithCancel(q.ctx)
	defer lapse()
	active.mu.Lock()
	active.lapsed = lapsed
	active.mu.Unlock()
	active.hear()
	go func() {
		ticker := time.NewTicker(limit / 60)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if time.Since(time.Unix(0, active.heard.Load())) > limit {
					active.mu.Lock()
					active.timedOut = true
					active.mu.Unlock()
					cancel()
					lapse()
					return
				}
			}
		}
	}()
	return provider.Run(ctx, job, reporter)
}

func (q *Queue) process(ctx context.Context, active *run) error {
	if err := q.ctx.Err(); err != nil {
		return err
	}
	job, err := q.start(active)
	if err != nil {
		return err
	}
	defer q.dropParts(active)
	// One Studio's stop cut resumes as it was, keeping its charge.
	provider := q.providers[job.Route()]
	var batch *media.Batch
	var reporter *Reporter
	if _, waits := provider.(EventProvider); job.Status == "running" || waits && job.Status == "queued" {
		if batch, err = q.files.NewBatch(); err != nil && job.RadianceID == "" && q.storageBack() != nil {
			// Not sent yet, so it goes back to wait with the rest.
			active.mu.Lock()
			active.requeue = true
			active.mu.Unlock()
		} else if err != nil {
			err = q.keep(ctx, active, func() (err error) {
				batch, err = q.files.NewBatch()
				return err
			})
		}
		if err == nil {
			defer batch.Close()
			if active.rewritten != nil {
				status := job.Status
				job, err = active.rewritten.Job, active.rewritten.Err
				job.Status = status
			} else {
				job, err = q.rewriter.Now(ctx, job)
			}
			// One resumed after a restart keeps the steps it was sent with.
			if err == nil && job.RadianceID == "" {
				err = q.db.Jobs.SavePromptHistory(ctx, job.ID, job.History)
			}
			if err == nil {
				// A source that is gone or unreadable stays so.
				if job, err = q.fitter.WithReferences(ctx, job); err != nil {
					err = failures.Permanent{Err: err}
				}
			}
			if err == nil {
				reporter = &Reporter{queue: q, run: active, batch: batch, look: make(chan struct{}, 1)}
				job.Member = active.member
				if onRadiance(job) {
					slog.Info("Generation job goes to Radiance", "id", job.ID, "model", cmp.Or(job.Member, job.Model), "trace", radiance.Trace(ctx))
				}
				err = q.runWithin(ctx, active, provider, job, reporter)
			}
		}
	}
	active.mu.Lock()
	job = active.job
	// An EventProvider's jobs keep status="queued" until their first event arrives.
	timedOut := err != nil && active.timedOut && (job.Status == "running" || job.Status == "queued")
	// A video that finished as it was stopped keeps its result.
	requeue := err != nil && active.requeue && job.Status != "cancelling"
	active.previews = nil
	// A run past its deadline or giving way stays cancellable while its stop is confirmed.
	active.finishing = job.Status != "cancelling" && !timedOut && !requeue
	if job.Status != "cancelling" && !requeue && q.ctx.Err() == nil {
		q.sample(active, err)
	}
	active.mu.Unlock()

	if job.Status == "cancelling" || timedOut || requeue {
		// A cloud job that moved to a local model has nothing left to stop.
		err = q.cancelRemote(q.providers[job.Route()], job)
		if q.ctx.Err() != nil {
			return q.ctx.Err()
		}
		active.mu.Lock()
		job = active.job
		if requeue && job.Status != "cancelling" {
			defer active.mu.Unlock()
			if err != nil {
				slog.Warn("stop a requeued job", "id", job.ID, "error", err)
				job.Status, job.Error = "failed", "Studio could not stop this run"
				return q.update(active, job, jobs.JobFailed)
			}
			if !slices.Contains(q.files.InParts(), job.ID) {
				if err := q.db.Jobs.ForgetStart(context.WithoutCancel(q.ctx), job.ID); err != nil {
					return err
				}
			}
			job.Status, job.Progress, job.RadianceID, job.Waiting = "queued", 0, "", ""
			return q.update(active, job, jobs.JobQueued)
		}
		if job.Status == "running" || job.Status == "queued" {
			job.Status, job.Temporary = "failed", true
			job.Error = fmt.Sprintf("The generator reported nothing on this run for %.0f minutes", deadlines[job.Route()].Minutes())
			if err != nil {
				slog.Warn("stop a timed-out job", "id", job.ID, "error", err)
				job.Error = fmt.Sprintf("The generator reported nothing on this run for %.0f minutes, and stopping it failed", deadlines[job.Route()].Minutes())
			}
			return q.fail(active, job, nil)
		}
		defer active.mu.Unlock()
		if err != nil {
			slog.Warn("stop a cancelled job", "id", job.ID, "error", err)
			job.Status, job.Error = "failed", "Studio could not stop this run"
			return q.update(active, job, jobs.JobFailed)
		}
		job.Status = "cancelled"
		return q.update(active, job, jobs.JobCancelled)
	}

	if q.ctx.Err() != nil {
		return q.ctx.Err()
	}
	// Radiance may still hold a request Studio gives up on, such as a video whose model is loading.
	if err != nil {
		if err := q.cancelRemote(q.providers[job.Route()], job); err != nil {
			slog.Warn("stop a failed job at Radiance", "id", job.ID, "error", err)
		}
	}
	q.freeModel(active)
	upscale := job.UpscaleAfter != nil
	if err == nil {
		err = q.keep(ctx, active, func() error {
			done, err := q.files.Commit(ctx, job, batch)
			if err == nil {
				job = done
			} else if !errors.Is(err, media.ErrNoMedia) {
				err = failures.Unsaved{Err: err}
			}
			return err
		})
	}
	active.mu.Lock()
	kept := active.kept
	if err == nil {
		active.job = job
		active.finishing = false
		active.mu.Unlock()
		jobs.JobDone.Publish(q.hub.Publish, job.AccountID, job)
		if kept != nil {
			q.dropRemote(job.ID, kept)
		}
		q.succeeded(job.Model, active.member)
		q.settled(job)
		if upscale {
			q.wg.Go(func() { q.upscaleAfter(job) })
		}
		return nil
	}
	if q.ctx.Err() != nil {
		active.finishing = false
		active.mu.Unlock()
		return q.ctx.Err()
	}
	slog.Warn("generation job failed", "id", job.ID, "trace", radiance.Trace(ctx), "error", err)
	job.Status, job.ErrorDetail, job.Temporary = "failed", wording.Truncate(err.Error(), 2000), !failures.Recurs(err)
	job.Error, job.ErrorCode = failures.Explain(err)
	return q.fail(active, job, err)
}

// fail saves a run's failed job, counts cause against its model, schedules its automatic retry and
// tells the account's screens. The caller holds active.mu, which fail releases.
func (q *Queue) fail(active *run, job jobs.Job, cause error) error {
	err := q.update(active, job, silent)
	failed := active.job
	// The database keeps no member.
	failed.Member = active.member
	active.finishing = false
	active.mu.Unlock()
	if err != nil {
		return err
	}
	q.failed(failed, cause)
	failed.RetryAt = q.scheduleRetry(failed, cause)
	if failed.RetryAt != 0 {
		active.mu.Lock()
		active.job.RetryAt = failed.RetryAt
		active.mu.Unlock()
	} else if failures.RefusedAsAsked(cause) && failed.Retryable {
		held, err := q.db.Jobs.HoldGroupModel(context.WithoutCancel(q.ctx), failed)
		if err != nil {
			slog.Warn("hold a run's model after its first jobs failed alike", "job", failed.ID, "error", err)
		} else if held {
			_, _ = q.publishState(context.WithoutCancel(q.ctx), failed.AccountID)
		}
	}
	jobs.JobFailed.Publish(q.hub.Publish, failed.AccountID, failed)
	return nil
}

// sample records how long the run's current provider took, or that it failed; active.mu is held.
// A run resumed after a restart, or refused before it was sent, has no time to record, and one
// whose result Studio couldn't keep didn't fail.
func (q *Queue) sample(active *run, err error) {
	if active.sent.IsZero() || err != nil && (failures.Refusal(err) || failures.StorageFault(err)) {
		return
	}
	job := active.job
	q.db.Statistics.AddSample(statistics.ModelSample{Model: job.Model, Provider: cmp.Or(job.Provider, provenance.ProviderRadiance), Kind: job.Kind,
		Duration: time.Since(active.sent), Succeeded: err == nil})
}

// dropRemote has drop delete the generator's copy of what Studio has kept of a job.
func (q *Queue) dropRemote(job int64, drop func(context.Context) error) {
	q.wg.Go(func() {
		ctx, cancel := context.WithTimeout(q.ctx, 5*time.Second)
		defer cancel()
		if err := drop(ctx); err != nil {
			slog.Warn("delete a saved result from the generator", "job", job, "error", err)
		}
	})
}

// dropParts removes what a run kept of its parts once its job has settled.
func (q *Queue) dropParts(active *run) {
	active.mu.Lock()
	job := active.job
	active.mu.Unlock()
	if job.Route() != "video" || job.Status != "done" && job.Status != "failed" && job.Status != "cancelled" {
		return
	}
	if err := q.files.DropParts(job.ID); err != nil {
		slog.Warn("remove a settled job's parts", "job", job.ID, "error", err)
	}
}

// silent has update save a job without telling the account's screens.
var silent events.Kind[jobs.Job]

func (q *Queue) update(active *run, job jobs.Job, event events.Kind[jobs.Job]) error {
	updated, err := q.db.Jobs.UpdateJob(context.WithoutCancel(q.ctx), job)
	if err != nil {
		return err
	}
	if updated.Status == "running" {
		updated.Phase = job.Phase
	}
	active.job = updated
	// An overdue load keeps its deferral while it runs (waitsForLoad).
	if updated.Status != "queued" && updated.Status != "running" {
		q.mu.Lock()
		delete(q.deferred, updated.ID)
		q.mu.Unlock()
	}
	if event != silent {
		event.Publish(q.hub.Publish, job.AccountID, updated)
	}
	if updated.Status == "failed" || updated.Status == "cancelled" {
		q.settled(updated)
	}
	return nil
}

// settled drops the job's group pause once the whole group has finished.
func (q *Queue) settled(job jobs.Job) {
	if err := q.db.Jobs.ClearGroupHold(context.WithoutCancel(q.ctx), job.AccountID, job.GroupID); err != nil {
		slog.Error("clear a finished group's pause", "group", job.GroupID, "error", err)
	}
}

// Sleep waits delay, or returns why ctx ended first.
func Sleep(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
