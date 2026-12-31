package queue

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type Reporter struct {
	queue *Queue
	run   *run
	batch *media.Batch
	// heldSince is when Radiance first held the run for a reason, guarded by run.mu; checked is
	// when CheckHold last asked why.
	heldSince time.Time
	checked   time.Time
	// failedLoads counts the times this hold found the model's last load failed, guarded by run.mu.
	failedLoads int
	// crowdedLoad is whether the last of them found other models holding the memory, guarded by run.mu.
	crowdedLoad bool
	// look has WatchHold ask why Radiance holds the run now; nil for a run nothing watches.
	look chan struct{}
	// part is which of a long clip's parts is being made, from 0; parts is 0 for a clip made in one go.
	part, parts int
}

// started moves a job that waits for Radiance to start it to running. The caller holds r.run.mu.
func (r *Reporter) started() error {
	job := r.run.job
	if job.Status != "queued" {
		return nil
	}
	job.Status, job.Waiting = "running", ""
	return r.queue.update(r.run, job, jobs.JobProgress)
}

// Started marks an EventProvider's job as running once its provider accepts the stream, even when no
// intermediate preview events are requested.
func (r *Reporter) Started() error {
	r.run.hear()
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	return r.started()
}

// Loading tells the account's screens that Radiance is loading the model its job waits on.
func (r *Reporter) Loading(model string) {
	r.run.mu.Lock()
	account := r.run.job.AccountID
	r.run.mu.Unlock()
	models.ModelLoads.Publish(r.queue.hub.Publish, account, models.ModelLoading{Model: model})
}

func (r *Reporter) Progress(progress int) error {
	r.run.hear()
	if r.parts > 0 {
		progress = (100*r.part + progress) / r.parts
	}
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
		if time.Since(r.run.stepped) >= stepEvery {
			r.run.stepped = time.Now()
			jobStep.Publish(q.hub.Publish, job.AccountID, step{job.ID, progress, job.Phase})
		}
		return nil
	}
	r.run.saved = time.Now()
	return q.update(r.run, job, jobs.JobProgress)
}

// step is a running job's progress between saves, and its phase.
type step struct {
	ID       int64  `json:"id"`
	Progress int    `json:"progress"`
	Phase    string `json:"phase,omitempty"`
}

// partial is where a running job's newest preview is.
type partial struct {
	Index int    `json:"index"`
	Step  int    `json:"step"`
	URL   string `json:"url"`
}

var (
	jobPartial = events.Of[partial]("job.partial")
	jobStep    = events.Of[step]("job.step")
)

// Phase tells the account's screens what a running video is doing (jobs.Job's Phase) as soon
// as it changes.
func (r *Reporter) Phase(phase string) {
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	job := r.run.job
	if job.Status != "running" || r.run.finishing || job.Phase == phase {
		return
	}
	job.Phase = phase
	r.run.job = job
	jobStep.Publish(r.queue.hub.Publish, job.AccountID, step{job.ID, job.Progress, phase})
}

// progressEvery is how often a run's progress is written, with the whole job; between writes,
// screens hear its progress and previews at most every stepEvery.
const (
	progressEvery = 5 * time.Second
	stepEvery     = 250 * time.Millisecond
)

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
		r.run.previews, r.run.shown = make(map[int]Preview), make(map[int]time.Time)
	}
	r.run.previews[index] = preview
	if time.Since(r.run.shown[index]) < stepEvery {
		return
	}
	r.run.shown[index] = time.Now()
	if job.Unseen() {
		return
	}
	jobPartial.Publish(r.queue.hub.Publish, job.AccountID, partial{index, step, fmt.Sprintf("/api/jobs/%d/previews/%d", job.ID, index)})
}

// Submitted records the job's start and lets the next unpaused job start; Submit calls it once
// the provider has the job. Streaming providers call it just before sending their request.
func (r *Reporter) Submitted() {
	r.run.mu.Lock()
	if r.run.sent.IsZero() {
		r.run.sent = time.Now()
	}
	r.run.mu.Unlock()
	r.run.submitOnce.Do(func() {
		r.run.mu.Lock()
		id := r.run.job.ID
		r.run.mu.Unlock()
		if err := r.queue.db.Jobs.StartJob(context.WithoutCancel(r.queue.ctx), id); err != nil {
			slog.Error("record generation job start", "id", id, "error", err)
		}
		close(r.run.submitted)
	})
}

// Yield sends a run Radiance hasn't started back to wait, reporting true: Dream's while someone's
// own work on Radiance runs or waits, and a video Radiance hasn't taken, however overdue, while an
// image it starts after waits. Neither asks Radiance to load its model again then; the run returns and
// goes back in the queue.
func (r *Reporter) Yield() bool {
	q := r.queue
	r.run.mu.Lock()
	job := r.run.job
	r.run.mu.Unlock()
	others := q.companyOf(job)
	q.mu.Lock()
	yields := q.givesWay(job, others) != nil
	q.mu.Unlock()
	if yields {
		r.run.mu.Lock()
		r.run.requeue = true
		r.run.mu.Unlock()
	}
	return yields
}

// Sidestep puts a run whose pool member can't load back to wait, reporting true, when a working
// member of its pool can make it instead: once Studio has withdrawn the request for its load failing,
// or, with spent, for any failed load it won't ask for again. The failure counts against the member.
func (r *Reporter) Sidestep(err error, spent bool) bool {
	held, _ := errors.AsType[fleet.HeldError](err)
	if !held.Failed && !(spent && failures.Unloaded(err)) {
		return false
	}
	q := r.queue
	r.run.mu.Lock()
	job := r.run.job
	r.run.mu.Unlock()
	if job.Member = r.run.member; job.Member == "" || job.Status == "cancelling" {
		return false
	}
	q.ensureFleet(q.ctx)
	q.mu.Lock()
	other := q.sibling(job)
	q.mu.Unlock()
	if other == "" {
		return false
	}
	slog.Warn("run a job on another member of its pool, as its own can't load", "id", job.ID, "member", job.Member, "other", other, "error", err)
	q.failed(job, err)
	r.run.mu.Lock()
	r.run.requeue = true
	r.run.mu.Unlock()
	return true
}

// Waiting records that Radiance still holds the run in its queue, which the deadline doesn't count.
func (r *Reporter) Waiting() { r.run.hear() }

// Submit lets an in-flight request return a cancellable ID even if the user cancels.
func (r *Reporter) Submit(start func(context.Context) (string, error)) (string, error) {
	defer r.Submitted()
	q := r.queue
	r.run.mu.Lock()
	cancelled := r.run.job.Status == "cancelling"
	lapsed := r.run.lapsed
	r.run.mu.Unlock()
	if cancelled {
		return "", context.Canceled
	}
	ctx := q.ctx
	if lapsed != nil {
		ctx = lapsed
	}
	id, err := start(ctx)
	if err != nil {
		return "", err
	}
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	job := r.run.job
	job.RadianceID = id
	return id, q.update(r.run, job, silent)
}

// Ordering saves that an order costing money is about to leave, so a restart before its ID or
// result is saved stops the job rather than ordering again. An error means the order must not leave.
func (r *Reporter) Ordering() error {
	r.run.mu.Lock()
	id := r.run.job.ID
	r.run.mu.Unlock()
	if err := r.queue.db.Jobs.MarkOrdered(context.WithoutCancel(r.queue.ctx), id); err != nil {
		return failures.Reason{Text: "Studio could not save this order, so it was not sent — try again", Err: err}
	}
	return nil
}

// OrderRefused saves that the provider refused the order, so the job may be sent again.
func (r *Reporter) OrderRefused() {
	r.run.mu.Lock()
	id := r.run.job.ID
	r.run.mu.Unlock()
	if err := r.queue.db.Jobs.ClearOrdered(context.WithoutCancel(r.queue.ctx), id); err != nil {
		slog.Warn("clear a refused order", "id", id, "error", err)
	}
}

// Resubmit reports whether the job may be sent again after Radiance lost it, which it may once.
func (r *Reporter) Resubmit() (bool, error) {
	r.run.mu.Lock()
	id := r.run.job.ID
	r.run.mu.Unlock()
	return r.queue.db.Jobs.ClaimResubmit(context.WithoutCancel(r.queue.ctx), id)
}

// Save stores a result that has arrived; one still to download goes through SaveFrom.
func (r *Reporter) Save(ctx context.Context, input media.Input) error {
	data, err := io.ReadAll(input.Body)
	input.Body.Close()
	if err != nil {
		return err
	}
	return r.SaveFrom(ctx, input.Record, func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(data)), nil })
}

// SaveFrom stores the result open reads, opening it again for each try while Studio's storage
// fails (Queue.keep). An error from open or from reading what it opened is the caller's to retry.
func (r *Reporter) SaveFrom(ctx context.Context, record items.Media, open func() (io.ReadCloser, error)) error {
	return r.Keep(ctx, func() error {
		body, err := open()
		if err != nil {
			return err
		}
		return r.Stage(ctx, media.Input{Record: record, Body: body})
	})
}

// Keep runs save, again while Studio's storage fails (Queue.keep).
func (r *Reporter) Keep(ctx context.Context, save func() error) error {
	return r.queue.keep(ctx, r.run, save)
}

// Part has the run make part i of a long clip's n, whose progress is its share of the clip's and whose
// result is kept beside the others; n is 0 once every part is made.
func (r *Reporter) Part(i, n int) { r.part, r.parts = i, n }

// Kept has drop delete the generator's copy of the result once Studio has kept its own, which for a
// long clip's part it has already.
func (r *Reporter) Kept(drop func(context.Context) error) {
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	if r.parts > 0 {
		r.queue.dropRemote(r.run.job.ID, drop)
		return
	}
	r.run.kept = drop
}

// Stage adds a result to the run's batch, a PNG with its prompt and settings written into it as
// other tools read them.
func (r *Reporter) Stage(ctx context.Context, input media.Input) error {
	r.run.mu.Lock()
	job := r.run.job
	r.run.mu.Unlock()
	if r.parts > 0 {
		defer input.Body.Close()
		if err := r.queue.files.SavePart(job.ID, r.part, job.RadianceID, input.Body); err != nil {
			return err
		}
		r.run.hear()
		return nil
	}
	if job.Action == "extend" && job.ParentID != nil && input.Record.Kind == "video" {
		var err error
		if input, err = r.queue.files.JoinExtension(ctx, *job.ParentID, input); errors.Is(err, media.ErrJoin) {
			// Another run would make an extension only to fail the same way.
			return failures.Permanent{Err: err}
		} else if err != nil {
			return err
		}
		r.run.hear()
	}
	if input.Record.MIME == "image/png" && input.Record.Prompt != "" {
		input.Body = media.WithParameters(input.Body, media.Parameters(input.Record, func(kind, id string) string {
			// A cloud model is named from its ID, as the Library names it once an item holds it.
			if kind == "model" && r.queue.cloudMakes(id) != "" {
				return modelnames.FromCloudID(id)
			}
			return r.queue.db.Models.LibraryName(ctx, kind, id)
		}))
	}
	// A download that keeps dropping isn't word from the generator, so the deadline still ends it.
	if err := r.batch.Add(ctx, input); err != nil {
		return err
	}
	r.run.hear()
	return nil
}

// Sending records the prompt job's request is about to go with, where its provider changed it since
// the step noting what is sent was made.
func (r *Reporter) Sending(ctx context.Context, job jobs.Job, prompt string) error {
	last := len(job.History) - 1
	prompt = strings.TrimSpace(prompt)
	if last < 0 || job.History[last].Step != provenance.StepSent || job.History[last].Prompt == prompt {
		return nil
	}
	history := slices.Clone(job.History)
	history[last].Prompt = prompt
	return r.queue.db.Jobs.SavePromptHistory(ctx, job.ID, history)
}

// Hold shows on the job why Radiance holds it before starting it, or clears that when why is
// empty, and returns fleet.HeldError once the run has been held fleet.HoldLimit without a break. Waiting for
// memory while another of Studio's requests runs doesn't count, as that request frees it.
func (r *Reporter) Hold(why string) error {
	counts := why != "" && (why != fleet.WaitingForCard && why != fleet.WaitingForMemory || !r.queue.otherModelBusy(jobs.Job{Model: r.run.model}))
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	switch {
	case !counts:
		r.heldSince = time.Time{}
	case r.heldSince.IsZero():
		r.heldSince = time.Now()
	}
	job := r.run.job
	if job.Waiting != why && !r.run.finishing && (job.Status == "queued" || job.Status == "running") {
		job.Waiting = why
		if err := r.queue.update(r.run, job, jobs.JobProgress); err != nil {
			return err
		}
	}
	if counts && time.Since(r.heldSince) > fleet.HoldLimit {
		// The error names what held the run, without the load progress last seen.
		what, _, _ := strings.Cut(why, " · ")
		return fleet.HeldError{Why: what}
	}
	return nil
}

// Loads shows why, that the model is loading, on a job showing nothing, and has WatchHold ask how
// far that is.
func (r *Reporter) Loads(why string) {
	r.run.mu.Lock()
	shown := r.run.job.Waiting != ""
	r.run.mu.Unlock()
	if !shown {
		_ = r.Hold(why)
	}
	select {
	case r.look <- struct{}{}:
	default:
	}
}

// holdFor holds the run for why, as Hold does, and counts a load found failed, returning
// fleet.HeldError with failure once that has happened fleet.LoadFailLimit times since the hold began, counted
// afresh once a load that found others holding the memory fails with it free.
func (r *Reporter) holdFor(why, failure string) error {
	if err := r.Hold(why); err != nil {
		return err
	}
	r.run.mu.Lock()
	defer r.run.mu.Unlock()
	switch {
	case why == "":
		r.failedLoads = 0
	case failure != "":
		crowded := fleet.MemoryWait(fleet.HeldError{Why: failure, Failed: true})
		if r.crowdedLoad && !crowded {
			r.failedLoads = 0
		}
		r.crowdedLoad = crowded
		r.failedLoads++
	}
	if failure != "" && r.failedLoads >= fleet.LoadFailLimit {
		return fleet.HeldError{Why: failure, Failed: true}
	}
	return nil
}

// Rest waits delay before a request whose model found no memory (cause) is sent again, showing so
// on its job. Other models' waiting work may start meanwhile, but no more of this model's, which
// would only fail the same load.
func (r *Reporter) Rest(ctx context.Context, cause error, delay time.Duration) error {
	why := fleet.WaitingForCard
	if fleet.HostMemory(cause) {
		why = fleet.WaitingForMemory
	}
	_ = r.Hold(why)
	q := r.queue
	resting := func(on bool) {
		q.mu.Lock()
		r.run.resting = on
		q.mu.Unlock()
	}
	resting(true)
	defer resting(false)
	q.wg.Go(q.releaseNext)
	return Sleep(ctx, delay)
}

// CheckHold asks reason why Radiance holds the run at most every fleet.HoldPoll, then holds it for that.
func (r *Reporter) CheckHold(ctx context.Context, reason func(context.Context) (string, string)) error {
	if r.checked.IsZero() {
		r.checked = time.Now()
	}
	if time.Since(r.checked) < fleet.HoldPoll {
		return nil
	}
	r.checked = time.Now()
	return r.holdFor(reason(ctx))
}

// WatchHold holds a request for what reason says while Radiance hasn't started it, first after
// fleet.LoadPoll, then every fleet.HoldPoll, or fleet.LoadPoll while there is a reason, stopping the request with
// fleet.HeldError past fleet.HoldLimit or once its model's load keeps failing, counted once a fleet.HoldPoll; the
// returned func ends the watch. The watch of a run with previews (queued) ends once its job starts.
// One without starts as Radiance accepts it, which is before its model loads, so its watch goes on.
func (r *Reporter) WatchHold(ctx context.Context, stop context.CancelCauseFunc, reason func(context.Context) (string, string), queued bool) func() {
	watchCtx, cancel := context.WithCancel(ctx)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		started := func() bool {
			r.run.mu.Lock()
			defer r.run.mu.Unlock()
			return queued && r.run.job.Status != "queued"
		}
		timer := time.NewTimer(fleet.LoadPoll)
		defer timer.Stop()
		counted := time.Now()
		for {
			select {
			case <-watchCtx.Done():
				return
			case <-r.look:
			case <-timer.C:
			}
			if started() {
				return
			}
			why, failure := reason(watchCtx)
			// The job may have started while Radiance answered.
			if watchCtx.Err() != nil || started() {
				return
			}
			if why != "" && failure == "" {
				timer.Reset(fleet.LoadPoll)
			} else {
				timer.Reset(fleet.HoldPoll)
			}
			if failure != "" {
				if time.Since(counted) < fleet.HoldPoll {
					failure = ""
				} else {
					counted = time.Now()
				}
			}
			if err := r.holdFor(why, failure); err != nil {
				stop(err)
				return
			}
		}
	}()
	return func() {
		cancel()
		<-stopped
	}
}
