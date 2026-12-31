package queue

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// dispatch starts a committed job unless a pause, hold or busy model keeps it waiting. When the
// hold can't be read, the job stays queued: a later resume or release starts it.
func (q *Queue) dispatch(ctx context.Context, job jobs.Job) {
	held, err := q.db.Jobs.JobHeld(ctx, job)
	if err != nil {
		slog.Error("read queue hold; the job stays queued", "job", job.ID, "error", err)
	}
	q.arrived.Add(1)
	jobs.JobQueued.Publish(q.hub.Publish, job.AccountID, job)
	if !held && err == nil {
		q.launch(job)
	}
}

// releaseJobs starts the waiting jobs list reads, every account's when account is 0, in its order.
// One release runs at a time, so a run finishing during another can't start a later job first. It takes q.creating only to start
// each job, never while a provider takes it, and each job reaches its provider before the next
// starts, so providers receive queue order. A model busy as the pass begins keeps its jobs
// waiting for the whole pass: freeing it starts another pass, so a later job can't take it first.
// Likewise a job left waiting keeps its model's later jobs waiting, so they can't overtake it when
// what held it ends mid-pass and a long line is read only once: own and Dream's apart, and images and
// videos, as a video may wait for an image on its own model placed after it.
func (q *Queue) releaseJobs(ctx context.Context, account int64, list func(context.Context) ([]jobs.Job, error)) error {
	q.releasing.Lock()
	defer q.releasing.Unlock()
	return q.releaseWaiting(ctx, account, list)
}

// releaseWaiting is releaseJobs with q.releasing held.
func (q *Queue) releaseWaiting(ctx context.Context, account int64, list func(context.Context) ([]jobs.Job, error)) error {
	q.mu.Lock()
	q.passed = map[string]bool{}
	q.mu.Unlock()
	busy := q.busyModels()
	listed, err := list(ctx)
	if err != nil {
		return err
	}
	// A paused or held job isn't tried again, so what it last waited for could since have ended.
	held, err := q.db.Jobs.HeldWaiting(ctx, account)
	if err != nil {
		return err
	}
	// passed are the jobs this pass leaves waiting, by what holds them, shown together.
	passed := map[hold][]jobs.Job{{}: held}
	show := func() {
		q.creating.Lock()
		defer q.creating.Unlock()
		for h, jobs := range passed {
			q.showWaits(jobs, h)
		}
		clear(passed)
	}
	defer show()
	if slices.ContainsFunc(listed, paced) {
		q.ensureFleet(ctx)
	}
	q.pruneDeferred(listed, account)
	listed = q.byAffinity(listed)
	type lane struct {
		model string
		kind  string
		dream bool
		paced bool
	}
	// waiting is what holds each lane's first job left waiting, which its later ones show too.
	waiting := map[lane]hold{}
	// rewriting are each lane's jobs passed over while their requests were being rewritten.
	rewriting := map[lane][]int64{}
	kept := companies{}
	for _, job := range listed {
		if err := ctx.Err(); err != nil {
			return err
		}
		if busy[job.Model] && paced(job) {
			q.mu.Lock()
			q.passed[job.Model] = true
			q.mu.Unlock()
			h := hold{model: job.Model}
			passed[h] = append(passed[h], job)
			continue
		}
		if h, waits := waiting[lane{job.Model, job.Kind, job.Background(), paced(job)}]; waits {
			if h != (hold{}) {
				passed[h] = append(passed[h], job)
			}
			continue
		}
		// One still being rewritten waits whatever the database says of it.
		q.mu.Lock()
		var preparing *hold
		if q.rewriting(job.ID) {
			preparing = q.waitsAlone(job)
		}
		q.mu.Unlock()
		if preparing != nil {
			its := lane{job.Model, job.Kind, job.Background(), paced(job)}
			rewriting[its] = append(rewriting[its], job.ID)
			passed[*preparing] = append(passed[*preparing], job)
			continue
		}
		q.creating.Lock()
		// A run leaves q.active only after recording its outcome, so checking it before reading the
		// job keeps a run that just finished from starting again.
		if q.activeRun(job.ID) != nil {
			q.creating.Unlock()
			continue
		}
		current, err := q.db.Jobs.JobRequest(ctx, job.AccountID, job.ID)
		var held bool
		if err == nil {
			held, err = q.db.Jobs.JobHeld(ctx, current)
		}
		var active *run
		switch {
		case errors.Is(err, sql.ErrNoRows):
		case err != nil:
			q.creating.Unlock()
			return err
		case !held && current.Status == "queued" && q.providers[current.Route()] != nil:
			its := lane{current.Model, current.Kind, current.Background(), paced(current)}
			var h hold
			active, h = q.try(current, &kept, rewriting[its])
			if active == nil {
				if h.runs(current) {
					q.showWait(current, h)
				} else if h != (hold{}) {
					passed[h] = append(passed[h], current)
				}
				if q.expanding(current.ID) {
					rewriting[its] = append(rewriting[its], current.ID)
				} else if h.why != WaitingForIdle {
					// How long a job waits for that is its own (QuietUntil).
					waiting[its] = h
				}
			}
		}
		q.creating.Unlock()
		if active == nil {
			continue
		}
		// The provider may take a while to accept it.
		show()
		select {
		case <-active.submitted:
		case <-active.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

// release starts the account's waiting jobs that nothing holds, then publishes its queue state.
func (q *Queue) release(ctx context.Context, account int64) (jobs.QueueState, error) {
	err := q.releaseJobs(ctx, account, func(ctx context.Context) ([]jobs.Job, error) { return q.db.Jobs.Releasable(ctx, account) })
	if err != nil {
		return jobs.QueueState{}, err
	}
	return q.publishState(ctx, account)
}

func (q *Queue) publishState(ctx context.Context, account int64) (jobs.QueueState, error) {
	state, err := q.db.Jobs.QueueState(ctx, account)
	if err == nil {
		jobs.QueueStateChanged.Publish(q.hub.Publish, account, state)
	}
	return state, err
}

func (q *Queue) Pause(ctx context.Context, account int64, paused bool) (jobs.QueueState, error) {
	q.creating.Lock()
	err := q.db.Jobs.SetQueuePaused(ctx, account, paused)
	q.creating.Unlock()
	if err != nil {
		return jobs.QueueState{}, err
	}
	return q.release(ctx, account)
}

// PauseGroup holds or releases the waiting jobs of one of the account's job groups.
func (q *Queue) PauseGroup(ctx context.Context, account, group int64, paused bool) (jobs.QueueState, error) {
	q.creating.Lock()
	err := q.db.Jobs.SetGroupPaused(ctx, account, group, paused)
	q.creating.Unlock()
	if err != nil {
		return jobs.QueueState{}, err
	}
	return q.release(ctx, account)
}

// Hold sets an administrator's hold on every account's waiting work. Lifting it starts every
// account's releasable jobs in one queue order and leaves accounts and groups their owners paused
// still held.
func (q *Queue) Hold(ctx context.Context, held bool) error {
	q.creating.Lock()
	err := q.db.Jobs.SetQueueHold(ctx, held)
	q.creating.Unlock()
	if err != nil {
		return err
	}
	if !held {
		if err := q.releaseJobs(ctx, 0, q.db.Jobs.ReleasableAll); err != nil {
			return err
		}
	}
	return q.publishStates(ctx)
}

// HoldDream pauses or resumes Dream for every account: its running work finishes and its waiting
// work stays, while everyone's own goes on. Accounts' own pauses of Dream stay as they are.
func (q *Queue) HoldDream(ctx context.Context, held bool) error {
	q.creating.Lock()
	err := q.db.Jobs.SetDreamHold(ctx, held)
	q.creating.Unlock()
	if err != nil {
		return err
	}
	if !held && q.dreamResumed != nil {
		q.dreamResumed()
	}
	// Holding it too may let go of work that waited on Dream's.
	if err := q.releaseJobs(ctx, 0, q.db.Jobs.ReleasableAll); err != nil {
		return err
	}
	return q.publishStates(ctx)
}

// SetDreamResumed registers what wakes Dream once an administrator resumes it for every account.
func (q *Queue) SetDreamResumed(resumed func()) { q.dreamResumed = resumed }

// publishStates publishes every account's queue state, as each one's Status button shows a hold, not
// only those with waiting work.
func (q *Queue) publishStates(ctx context.Context) error {
	accounts, err := q.db.Jobs.WaitingAccounts(ctx)
	if err != nil {
		return err
	}
	enabled, err := q.db.Accounts.AccessRecipients(ctx, 0, "*")
	if err != nil {
		return err
	}
	for _, account := range slices.Compact(slices.Sorted(slices.Values(append(accounts, enabled...)))) {
		if _, err := q.publishState(ctx, account); err != nil {
			return err
		}
	}
	return nil
}

// Retry submits a fresh attempt of a failed or cancelled job and archives the original, which it
// claims first so two retries never both run.
func (q *Queue) Retry(ctx context.Context, a accounts.Account, id int64) (jobs.Job, error) {
	if err := q.letGo(ctx, a.ID, id); err != nil {
		return jobs.Job{}, err
	}
	return q.retry(ctx, a, id, 0, false)
}

// letGo releases a job's model in its run, as running one of its jobs again tries that model again.
func (q *Queue) letGo(ctx context.Context, account, id int64) error {
	job, err := q.db.Jobs.Job(ctx, account, id)
	if err == nil {
		err = q.db.Jobs.ReleaseGroupModels(ctx, account, job.GroupID, job.Model)
	}
	return err
}

// retry runs a finished job again on its model, or on the closest working one when switches is set
// or Radiance no longer lists its model, which admission would refuse.
func (q *Queue) retry(ctx context.Context, a accounts.Account, id int64, retryAttempts int, switches bool) (jobs.Job, error) {
	return q.rerun(ctx, a, id, func(old jobs.Job) (jobs.Job, error) {
		if old.Status != "failed" && old.Status != "cancelled" {
			return old, failures.ErrJobState
		}
		fresh := again(old)
		fresh.RetryAttempts = retryAttempts
		if switches || paced(fresh) && !q.knownModel(ctx, fresh.Model) {
			if moved, ok := q.Closest(ctx, a, fresh, nil); ok {
				return moved, nil
			}
			if switches {
				return old, errNoSwitch
			}
		}
		return fresh, nil
	})
}

// again is a finished job's request as a new job.
func again(old jobs.Job) jobs.Job {
	return jobs.Job{Kind: old.Kind, Provider: old.Provider, Model: old.Model, Request: old.Request, References: old.References,
		LoRATriggers: old.LoRATriggers, UpscaleAfter: old.UpscaleAfter, Enhance: old.Enhance, EnhanceAddOns: old.EnhanceAddOns, SetAside: old.SetAside, ResultTitle: old.ResultTitle, Fallback: old.Fallback, ParentID: old.ParentID,
		SetID: old.SetID, GroupID: old.GroupID, Origin: old.Origin, OriginRef: old.OriginRef, OriginDetail: old.OriginDetail, Action: old.Action,
		Speed: old.Speed, Draft: old.Draft, Characters: old.Characters, History: old.History.Before()}
}

// RetrySmaller makes a failed job again at three quarters of each side, for one its model had no
// memory for, and archives the original. The size is rounded to one the model makes.
func (q *Queue) RetrySmaller(ctx context.Context, a accounts.Account, id int64) (jobs.Job, error) {
	if err := q.letGo(ctx, a.ID, id); err != nil {
		return jobs.Job{}, err
	}
	return q.rerun(ctx, a, id, func(old jobs.Job) (jobs.Job, error) {
		var params map[string]json.RawMessage
		var size string
		if old.Status != "failed" || json.Unmarshal(old.Request, &params) != nil || json.Unmarshal(params["size"], &size) != nil {
			return old, failures.ErrJobState
		}
		width, height := radiance.Size(size)
		if width <= 0 || height <= 0 {
			return old, failures.ErrJobState
		}
		width, height = width*3/4, height*3/4
		// A job run again is lifted to its model's fewest pixels, which would run this one as it failed.
		if old.Route() == "image" {
			card, _, err := jobrequest.KnownCard(ctx, q.db, old.Model)
			if err != nil {
				return old, err
			}
			if err := capability.ModelCapabilities(card).CheckLeast(width, height); err != nil {
				return old, err
			}
		}
		params["size"], _ = json.Marshal(strconv.Itoa(width) + "x" + strconv.Itoa(height))
		job := again(old)
		job.Request, _ = json.Marshal(params)
		return job, nil
	})
}

// RunLocally makes a failed cloud video again on a local video model, picked as for a refused job,
// and archives the original.
func (q *Queue) RunLocally(ctx context.Context, a accounts.Account, id int64) (jobs.Job, error) {
	return q.rerun(ctx, a, id, func(old jobs.Job) (jobs.Job, error) {
		if old.Status != "failed" || old.Provider != provenance.ProviderCloud || old.Kind != "video" {
			return old, failures.ErrJobState
		}
		local, ok := q.fallback(ctx, a, old, FallbackAsked)
		if !ok {
			return old, fmt.Errorf("%w: no local video model can make this", failures.ErrJobState)
		}
		return local, nil
	})
}

// rerun submits next's job in place of a finished one, which it claims and archives first so two
// reruns never both run.
func (q *Queue) rerun(ctx context.Context, a accounts.Account, id int64, next func(jobs.Job) (jobs.Job, error)) (jobs.Job, error) {
	old, err := q.db.Jobs.JobRequest(ctx, a.ID, id)
	if err != nil {
		return old, err
	}
	fresh, err := next(old)
	if err != nil {
		return old, err
	}
	fresh.RetryOf = cmp.Or(old.RetryOf, old.ID)
	fresh.Enhance = cmp.Or(fresh.Enhance, unenhanced)
	if !old.Retryable {
		return old, failures.ErrLinkedJob
	}
	// A pause left on a group that has since finished doesn't hold its retry.
	if err := q.db.Jobs.ClearGroupHold(ctx, a.ID, old.GroupID); err != nil {
		return old, err
	}
	claimed, err := q.db.Jobs.ClaimRetry(ctx, a.ID, id)
	if err != nil {
		return old, err
	}
	if !claimed {
		return old, failures.ErrJobState
	}
	job, err := q.Admit(ctx, a, fresh)
	if err != nil {
		if undo := q.db.Jobs.Unarchive(context.WithoutCancel(ctx), a.ID, id); undo != nil {
			slog.Error("return a job to the failed list after its retry was refused", "job", id, "error", undo)
		}
		return old, err
	}
	// The original left the list, which only the queue's counts tell the app.
	_, _ = q.publishState(ctx, a.ID)
	return job, nil
}

// RetryOutcome is one job's fresh attempt or the reason it could not be retried.
type RetryOutcome struct {
	ID    int64     `json:"id"`
	Job   *jobs.Job `json:"job,omitempty"`
	Error string    `json:"error,omitempty"`
}

// RetryEach submits a fresh attempt of each job and archives the original, so it leaves the
// failed list. A job that cannot be retried keeps its place and reports why.
func (q *Queue) RetryEach(ctx context.Context, a accounts.Account, ids []int64) []RetryOutcome {
	outcomes := make([]RetryOutcome, 0, len(ids))
	for _, id := range ids {
		job, err := q.Retry(ctx, a, id)
		outcomes = append(outcomes, retried(id, job, err))
	}
	return outcomes
}

func retried(id int64, job jobs.Job, err error) RetryOutcome {
	outcome := RetryOutcome{ID: id}
	switch {
	case err == nil:
		outcome.Job = &job
	case errors.Is(err, sql.ErrNoRows):
		outcome.Error = "Job not found"
	case failures.Refusal(err):
		outcome.Error = err.Error()
	default:
		slog.Error("retry job", "job", id, "error", err)
		outcome.Error = "Studio could not retry this job"
	}
	return outcome
}

// errStays is a held job no other model can make, which stays as it is.
var errStays = fmt.Errorf("%w: no other model can make this", failures.ErrJobState)

// RetryHeld runs a run's held models again: their failed jobs and then those waiting, on the same
// model, or each on the closest working one when switches is set. A model stays held while jobs
// only it can make wait for it.
func (q *Queue) RetryHeld(ctx context.Context, a accounts.Account, group int64, switches bool) ([]RetryOutcome, error) {
	state, err := q.db.Jobs.QueueState(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	listed, err := q.db.Jobs.GroupJobs(ctx, a.ID, group, "failed", "queued")
	if err != nil {
		return nil, err
	}
	listed = slices.DeleteFunc(listed, func(j jobs.Job) bool {
		return !slices.ContainsFunc(state.HeldModels, func(h jobs.HeldModel) bool { return h.Group == group && h.Model == j.Model }) ||
			j.Status == "failed" && !j.Retryable
	})
	if len(listed) == 0 {
		return nil, fmt.Errorf("%w: nothing in this run is paused", failures.ErrJobState)
	}
	if !switches {
		if err := q.db.Jobs.ReleaseGroupModels(ctx, a.ID, group, ""); err != nil {
			return nil, err
		}
	}
	outcomes := []RetryOutcome{}
	kept, moved, stayed := map[string]bool{}, false, false
	for _, job := range listed {
		if !switches {
			if job.Status == "failed" {
				fresh, err := q.Retry(ctx, a, job.ID)
				outcomes = append(outcomes, retried(job.ID, fresh, err))
			}
			continue
		}
		// One already at its provider runs on.
		if job.Status == "queued" && q.Sent(job.ID) {
			continue
		}
		// A waiting job is stopped to switch, so one no model can take keeps waiting instead.
		if _, ok := q.Closest(ctx, a, again(job), nil); !ok {
			outcomes, stayed = append(outcomes, retried(job.ID, job, errStays)), true
			kept[job.Model] = kept[job.Model] || job.Status == "queued"
			continue
		}
		if job.Status == "queued" {
			if _, err := q.cancel(ctx, a.ID, job.ID, true); err != nil {
				outcomes = append(outcomes, retried(job.ID, job, err))
				continue
			}
		}
		fresh, err := q.retry(ctx, a, job.ID, 0, true)
		outcomes = append(outcomes, retried(job.ID, fresh, err))
		moved = moved || err == nil
	}
	if switches {
		if stayed && !moved {
			return outcomes, errStays
		}
		for _, held := range state.HeldModels {
			if held.Group == group && !kept[held.Model] {
				if err := q.db.Jobs.ReleaseGroupModels(ctx, a.ID, group, held.Model); err != nil {
					return outcomes, err
				}
			}
		}
	}
	_, err = q.release(ctx, a.ID)
	return outcomes, err
}

// RetryFailed retries the account's failed jobs that can run again, or one group's when group is positive.
func (q *Queue) RetryFailed(ctx context.Context, a accounts.Account, group int64) ([]RetryOutcome, error) {
	var jobs []jobs.Job
	var err error
	if group > 0 {
		jobs, err = q.db.Jobs.GroupJobs(ctx, a.ID, group, "failed")
	} else {
		jobs, err = q.db.Jobs.FailedJobs(ctx, a.ID)
	}
	if err != nil {
		return nil, err
	}
	ids := []int64{}
	for _, job := range jobs {
		if job.Retryable {
			ids = append(ids, job.ID)
		}
	}
	return q.RetryEach(ctx, a, ids), nil
}

// Move places the account's waiting jobs ids together at position among its other waiting jobs and
// returns its waiting jobs in their new order.
func (q *Queue) Move(ctx context.Context, account int64, ids []int64, position int) ([]jobs.Job, error) {
	q.creating.Lock()
	defer q.creating.Unlock()
	for _, id := range ids {
		if q.activeRun(id) != nil {
			return nil, failures.ErrJobState
		}
	}
	waiting, err := q.db.Jobs.MoveWaiting(ctx, account, ids, position)
	if err == nil {
		waiting = slices.DeleteFunc(waiting, jobs.Job.Unseen)
		q.Annotate(ctx, waiting)
		jobs.QueueMoved.Publish(q.hub.Publish, account, waiting)
	}
	return waiting, err
}

func (q *Queue) CancelWaiting(ctx context.Context, account int64) ([]jobs.Job, error) {
	list, err := q.db.Jobs.Waiting(ctx, account)
	if err != nil {
		return nil, err
	}
	return q.cancelEach(ctx, account, slices.DeleteFunc(list, jobs.Job.Unseen), true)
}

// CancelWaitingFrom stops the account's waiting jobs that one origin asked for, such as a conversation.
func (q *Queue) CancelWaitingFrom(ctx context.Context, account int64, from provenance.Origin) ([]jobs.Job, error) {
	list, err := q.db.Jobs.Waiting(ctx, account)
	if err != nil {
		return nil, err
	}
	list = slices.DeleteFunc(list, func(job jobs.Job) bool { return job.Origin != from.Kind || job.OriginRef != from.Ref })
	return q.cancelEach(ctx, account, list, true)
}

// CancelGroup stops one group's unfinished jobs, or only its waiting ones.
func (q *Queue) CancelGroup(ctx context.Context, account, group int64, waitingOnly bool) ([]jobs.Job, error) {
	list, err := q.db.Jobs.GroupJobs(ctx, account, group, "queued", "running")
	if err != nil {
		return nil, err
	}
	return q.cancelEach(ctx, account, list, waitingOnly)
}

// StopAll stops every unfinished job the account may stop, Dream's included: its own, and every
// account's for an administrator. Work already saving its results finishes.
func (q *Queue) StopAll(ctx context.Context, account accounts.Account) ([]jobs.Job, error) {
	owner := account.ID
	if account.Role == accounts.Administrator {
		owner = 0
	}
	list, err := q.db.Jobs.Stoppable(ctx, owner)
	if err != nil {
		return nil, err
	}
	// Work already sent goes last, so no waiting job starts in the place it frees.
	waiting, sent := []jobs.Job{}, []jobs.Job{}
	for _, job := range list {
		if q.activeRun(job.ID) == nil {
			waiting = append(waiting, job)
		} else {
			sent = append(sent, job)
		}
	}
	stopped := []jobs.Job{}
	for _, list := range [][]jobs.Job{waiting, sent} {
		accounts := map[int64][]jobs.Job{}
		for _, job := range list {
			accounts[job.AccountID] = append(accounts[job.AccountID], job)
		}
		for _, account := range slices.Sorted(maps.Keys(accounts)) {
			cancelled, err := q.cancelEach(ctx, account, accounts[account], false)
			stopped = append(stopped, cancelled...)
			if err != nil {
				return stopped, err
			}
		}
	}
	return stopped, nil
}

// CancelEach stops each of the account's named jobs that is still unfinished.
func (q *Queue) CancelEach(ctx context.Context, account int64, ids []int64) ([]jobs.Job, error) {
	list := make([]jobs.Job, 0, len(ids))
	for _, id := range ids {
		list = append(list, jobs.Job{ID: id})
	}
	return q.cancelEach(ctx, account, list, false)
}

// cancelEach stops the account's jobs in list: those waiting together, so none starts in the place
// another leaves, then the rest one by one.
func (q *Queue) cancelEach(ctx context.Context, account int64, list []jobs.Job, waitingOnly bool) ([]jobs.Job, error) {
	waited, err := q.cancelWaiting(account, list)
	if err != nil {
		return nil, err
	}
	cancelled := []jobs.Job{}
	for _, job := range list {
		if stopped, ok := waited[job.ID]; ok {
			cancelled = append(cancelled, stopped)
			continue
		}
		job, err := q.cancel(ctx, account, job.ID, waitingOnly)
		if errors.Is(err, sql.ErrNoRows) || errors.Is(err, failures.ErrFinishing) {
			continue
		}
		if err != nil {
			return cancelled, err
		}
		if job.Status == "cancelled" || job.Status == "cancelling" {
			cancelled = append(cancelled, job)
		}
	}
	return cancelled, nil
}

// cancelWaiting cancels those of the account's jobs in list that wait unsent, in one write, and
// returns them by ID. Screens hear of them in one event, and in one of each run, comparison or chat
// that asked for them, as a stream holds few; observers hear of each.
func (q *Queue) cancelWaiting(account int64, list []jobs.Job) (map[int64]jobs.Job, error) {
	q.creating.Lock()
	defer q.creating.Unlock()
	ids := make([]int64, 0, len(list))
	for _, job := range list {
		if q.activeRun(job.ID) == nil {
			ids = append(ids, job.ID)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	// A client that leaves doesn't stop halfway what it asked for.
	listed, err := q.db.Jobs.CancelWaiting(context.WithoutCancel(q.ctx), account, ids)
	if err != nil {
		return nil, err
	}
	cancelled := make(map[int64]jobs.Job, len(listed))
	q.mu.Lock()
	for _, job := range listed {
		cancelled[job.ID] = job
		delete(q.expansions, job.ID)
		delete(q.deferred, job.ID)
		delete(q.runWaits, job.ID)
	}
	q.mu.Unlock()
	if shown := slices.DeleteFunc(slices.Clone(listed), jobs.Job.Unseen); len(shown) > 1 {
		jobs.QueueMoved.Publish(q.hub.Publish, account, shown)
	}
	told, groups := map[provenance.Origin]bool{}, map[int64]bool{}
	for _, job := range listed {
		from := provenance.Origin{Kind: job.Origin, Ref: job.OriginRef}
		publish := q.hub.Tell
		if !told[from] {
			publish = q.hub.Publish
		}
		told[from] = true
		jobs.JobCancelled.Publish(publish, account, job)
		if !groups[job.GroupID] {
			q.settled(job)
		}
		groups[job.GroupID] = true
	}
	return cancelled, nil
}

// PauseService pauses or resumes Studio's dispatch to the Radiance service that runs kind's jobs;
// work already sent finishes. Resuming starts the jobs that waited for it, in queue order.
func (q *Queue) PauseService(ctx context.Context, kind string, paused bool) error {
	q.creating.Lock()
	err := q.db.Jobs.SetServiceHold(ctx, kind, paused)
	q.creating.Unlock()
	if err != nil {
		return err
	}
	if paused {
		if waiting, err := q.db.Jobs.ReleasableAll(ctx); err == nil {
			q.pruneDeferred(waiting, 0)
		}
		return nil
	}
	return q.releaseJobs(ctx, 0, q.db.Jobs.ReleasableAll)
}

// StopService stops every job running on the Radiance service that runs kind's jobs, as an
// administrator's Stop does, and returns those it stopped.
func (q *Queue) StopService(ctx context.Context, kind string) ([]jobs.Job, error) {
	q.mu.Lock()
	runs := slices.Collect(maps.Values(q.active))
	q.mu.Unlock()
	stopped := []jobs.Job{}
	for _, active := range runs {
		active.mu.Lock()
		job := active.job
		active.mu.Unlock()
		if job.Route() != kind || (job.Status != "running" && job.Status != "queued") {
			continue
		}
		cancelled, err := q.cancelEach(ctx, job.AccountID, []jobs.Job{job}, false)
		if err != nil {
			return stopped, err
		}
		stopped = append(stopped, cancelled...)
	}
	return stopped, nil
}
