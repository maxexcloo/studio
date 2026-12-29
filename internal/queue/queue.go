// Package queue admits, orders and runs Studio's generation jobs.
//
// Chat and MCP do not cap generations per reply or session, and Studio sets no daily cloud limit:
// the provider's quota holds cloud work from Chat, MCP and Dream (Dream stops at its own
// stops-cloud-at), while direct composer and item runs use the chosen cloud model.
//
// Every origin's failed work retries by itself, then switches to the closest working model, a cloud
// job to its local fallback. A cloud job its moderation refuses switches to a local model
// automatically, whatever its origin, except a comparison's side, which keeps its model (Dream
// withdraws the pair). A prompt a local model refuses, a missing source or an invalid request never
// retries.
//
// Automatic GPU Use goes by who asked for the work. A person's images run across both cards, except
// while a text or speech model, Studio's or another app's, holds one: each image starting then runs
// on the other card alone, at once, rather than push that model out, and the next one after it
// leaves gets both again. Background work runs on one card. Videos, and images the one-card model can't make,
// always get both, and a chosen Speed or GPU Use wins.
package queue

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type Provider interface {
	Run(context.Context, store.Job, *Reporter) error
	Cancel(context.Context, store.Job) error
}

var ErrUnknownKind = errors.New("Unknown job kind")
var ErrFinishing = errors.New("Job results are being saved")

type Preview struct {
	MIME string
	Data []byte
}

type Queue struct {
	ctx         context.Context
	db          *store.Store
	files       *media.Files
	hub         *events.Hub
	prepareHook Prepare
	expandHook  Prepare
	cloudKind   func(model string) string
	// cloudResolutions are a cloud model's resolutions (SetCloud).
	cloudResolutions func(model string) []string
	providers        map[string]Provider
	// quiet is how long Dream's waiting work stays waiting after anyone's own work last changed or
	// they were last here (attended, in Unix milliseconds), and quietCancel, which q.mu guards,
	// cancels the timer waiting to look again once it has passed.
	quiet       time.Duration
	quietCancel context.CancelFunc
	attended    atomic.Int64
	onAttend    func()

	// upgradeHold keeps an account's upgrades of liked drafts waiting (SetUpgradeHold), and
	// upgradeTried is when each draft was last found impossible to upgrade; only UpgradeLiked uses it.
	upgradeHold  func(context.Context, store.Account) bool
	upgradeTried map[int64]time.Time

	// dreamResumed wakes Dream once its pause for every account ends (SetDreamResumed).
	dreamResumed func()

	// runLimits caps the upscale, audio and each kind of cloud runs in flight; 0 doesn't. q.mu
	// guards it.
	runLimits RunLimits
	// gpuUse is radiance.gpu-use, side whether the image work released last runs side by side with
	// text and placed when; q.mu guards them.
	gpuUse string
	side   bool
	placed time.Time

	// breaker pauses a model after repeated failures: streaks are each model's and pool member's
	// failures in a row, paused when each paused one resumes, and failedAt when each model whose load
	// failed was found so (down). q.mu guards them.
	breaker  Breaker
	streaks  map[string]int
	paused   map[string]time.Time
	failedAt map[string]time.Time

	// retryMu guards the automatic retry settings (delay and maximum).
	retryMu sync.Mutex
	delay   time.Duration
	maximum int

	creating  sync.Mutex
	releasing sync.Mutex
	// again holds one signal while a release pass is still to begin, which every releaseNext before it
	// leaves to that pass. arrived counts the jobs that arrived or started, after which what a pass read
	// of other waiting work is read again.
	again    chan struct{}
	arrived  atomic.Int64
	mu       sync.Mutex
	draining bool
	active   map[int64]*run
	// expansions are the waiting Radiance jobs' rewritten requests by job, and rewrites each run's
	// still to finish; q.mu guards both.
	expansions map[int64]*expansion
	rewrites   map[rewriteRun]*rewrites
	rewriters  func(context.Context, store.Account) int
	// view is Radiance's fleet as last read, and deferred the jobs that wait for another model
	// before their own loads; q.mu guards them alongside lastModel, turn and fleetDirty.
	view       *fleetView
	fleetDirty bool
	lastModel  string
	// passed are the models in flight whose waiting jobs, or others' loads, the last release pass went by.
	passed map[string]bool
	turn   turn
	// turns is when a model of each account's last took a turn.
	turns    map[int64]time.Time
	deferred map[int64]deferral
	// runWaits are the jobs last found waiting for another model's run, whose time left Annotate
	// adds to the reason the database keeps.
	runWaits map[int64]runWait
	// stopped counts how often each Dream job gave way after Radiance started it (yieldDream).
	stopped map[int64]int
	wg      sync.WaitGroup
	// textHolds counts background text requests that wait for or hold the GPUs, which Dream's
	// next run waits out (TextTurn, BetweenDream). textWake closes and swaps when a paced model finishes.
	textHolds int
	textWake  chan struct{}
	// storage is set while Studio can't write to its data folder, and closes once it can (keep), looking
	// every storagePoll; q.mu guards it. saveDelays are the waits between tries at keeping a result.
	storage     chan struct{}
	storagePoll time.Duration
	saveDelays  []time.Duration
	// preloaded remembers when each concrete model was last asked to preload (Preload).
	preloaded map[string]time.Time
}

type run struct {
	// paced, dream, own, model and member (the pool member it runs on, place) are the job's as it
	// launched, readable under q.mu alone; paced clears once Radiance has finished the request,
	// while Studio still saves its results.
	paced bool
	// resting, guarded by q.mu, says the run waits to be sent again once its model may find memory
	// (Reporter.rest), so other models' work needn't wait for it.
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
	job store.Job
	// sent is when the job's current provider had its request, for sample.
	sent      time.Time
	expansion *expansion
	finishing bool
	// requeue stops a request and puts it back to wait: Dream's, which a person's work needs the
	// GPUs for, a video Radiance hasn't started while an image waits, one whose pool member can't
	// load (sidestep), or one not sent when Studio's storage failed.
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

func New(ctx context.Context, db *store.Store, files *media.Files, hub *events.Hub, providers map[string]Provider) *Queue {
	return &Queue{ctx: ctx, db: db, files: files, hub: hub, providers: providers, active: make(map[int64]*run),
		expansions: map[int64]*expansion{}, rewrites: map[rewriteRun]*rewrites{}, passed: map[string]bool{}, deferred: map[int64]deferral{}, runWaits: map[int64]runWait{}, turns: map[int64]time.Time{}, upgradeTried: map[int64]time.Time{},
		streaks: map[string]int{}, paused: map[string]time.Time{}, failedAt: map[string]time.Time{}, stopped: map[int64]int{}, textWake: make(chan struct{}), again: make(chan struct{}, 1),
		storagePoll: 10 * time.Second, saveDelays: []time.Duration{time.Second, 3 * time.Second, 10 * time.Second}, preloaded: map[string]time.Time{}}
}

func (q *Queue) Resume() error {
	jobs, err := q.db.Unfinished(q.ctx)
	if err != nil {
		return err
	}
	if slices.ContainsFunc(jobs, paced) {
		q.ensureFleet(q.ctx)
	}
	ids := make([]int64, len(jobs))
	for i, job := range jobs {
		ids[i] = job.ID
	}
	if err := q.files.KeepParts(ids); err != nil {
		slog.Warn("remove settled jobs' parts", "error", err)
	}
	// Runs already at Radiance take their models before waiting jobs ask for them; queued jobs follow affinity.
	var active, queued []store.Job
	for _, job := range jobs {
		if job.Status == "queued" {
			queued = append(queued, job)
		} else {
			active = append(active, job)
		}
	}
	jobs = append(active, q.byAffinity(queued)...)
	for _, job := range jobs {
		if job.Status == "queued" && q.providers[job.Route()] != nil {
			held, err := q.db.JobHeld(q.ctx, job)
			if err != nil {
				slog.Error("read queue hold; the job stays queued", "job", job.ID, "error", err)
			}
			if held || err != nil {
				continue
			}
		}
		switch {
		case job.Status == "cancelling" && job.RadianceID == "":
			job.Status = "cancelled"
			err = q.update(&run{job: job}, job, store.JobCancelled)
		case q.providers[job.Route()] == nil:
			job.Status = "failed"
			job.Error = "Studio no longer runs this kind of work"
			err = q.update(&run{job: job}, job, store.JobFailed)
		case job.Status == "running" && job.RadianceID == "":
			// One whose order was sent may have been bought, so only a person runs it again.
			var ordered bool
			if ordered, err = q.db.Ordered(q.ctx, job.ID); err != nil {
				return err
			} else if ordered {
				job.Status, job.Error, job.Temporary = "failed", orderLost(job.Kind), false
				err = q.update(&run{job: job}, job, store.JobFailed)
				break
			}
			// A run a restart interrupted before Radiance gave it an ID starts again, once.
			var again bool
			if again, err = q.db.ClaimResubmit(q.ctx, job.ID); again {
				q.launch(job)
			} else if err == nil {
				job.Status = "failed"
				job.Error = "Studio restarted twice during this run — try again"
				err = q.update(&run{job: job}, job, store.JobFailed)
			}
		default:
			q.launch(job)
		}
		if err != nil {
			return err
		}
	}
	return q.resumeRetries()
}

func (q *Queue) activeRun(id int64) *run {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.active[id]
}

// Sent reports whether a job has left Studio's queue for its provider; a waiting job has not.
func (q *Queue) Sent(id int64) bool { return q.activeRun(id) != nil }

func (q *Queue) Preview(account, id int64, index int) (Preview, bool) {
	active := q.activeRun(id)
	if active == nil {
		return Preview{}, false
	}
	active.mu.Lock()
	defer active.mu.Unlock()
	if active.job.AccountID != account {
		return Preview{}, false
	}
	preview, ok := active.previews[index]
	return preview, ok
}

func (q *Queue) Cancel(ctx context.Context, account, id int64) (store.Job, error) {
	return q.cancel(ctx, account, id, false)
}

func (q *Queue) cancel(ctx context.Context, account, id int64, waitingOnly bool) (store.Job, error) {
	active := q.activeRun(id)
	if active == nil {
		// A list request can see the queued row while Create is still registering it.
		q.creating.Lock()
		active = q.activeRun(id)
		if active == nil {
			job, err := q.db.Job(ctx, account, id)
			if err == nil && !waitingOnly {
				q.clearSettled(ctx, job)
			}
			if err == nil && job.Status == "queued" {
				q.mu.Lock()
				delete(q.expansions, id)
				delete(q.deferred, id)
				q.mu.Unlock()
				job.Status = "cancelled"
				held := &run{job: job}
				err = q.update(held, job, store.JobCancelled)
				job = held.job
			}
			q.creating.Unlock()
			return job, err
		}
		q.creating.Unlock()
	}

	active.mu.Lock()
	defer active.mu.Unlock()
	job := active.job
	if job.AccountID != account {
		return store.Job{}, sql.ErrNoRows
	}
	if waitingOnly && job.Status != "queued" {
		return job, nil
	}
	// A run that has recorded its failure stays registered while it wraps up.
	if job.Status == "failed" || job.Status == "cancelled" {
		q.clearSettled(ctx, job)
		return job, nil
	}
	if active.finishing {
		return job, ErrFinishing
	}
	switch job.Status {
	case "queued", "running":
		job.Status = "cancelling"
		if err := q.update(active, job, store.JobCancelling); err != nil {
			return job, err
		}
		active.previews = nil
		active.cancel()
	}
	return active.job, nil
}

// clearSettled clears a failed or cancelled job from the queue, as stopping a finished job does.
func (q *Queue) clearSettled(ctx context.Context, job store.Job) {
	if job.Status != "failed" && job.Status != "cancelled" {
		return
	}
	if n, err := q.db.ArchiveJobs(ctx, job.AccountID, []int64{job.ID}); err == nil && n > 0 {
		store.QueueCleared.Publish(q.hub.Publish, job.AccountID, store.Cleared{Cleared: n})
	}
}

func (q *Queue) Wait() {
	q.mu.Lock()
	if q.quietCancel != nil {
		q.quietCancel()
		q.quietCancel = nil
	}
	q.mu.Unlock()
	q.wg.Wait()
}

// Requeue puts the runs a stop of Studio cut back to wait, once they are cancelled, so the next
// start sends them again; a run cut without it, as by a crash, starts again only once, and one whose
// order costing money was sent never does (Reporter.Ordering).
func (q *Queue) Requeue(ctx context.Context) error {
	return q.db.RequeueUnsent(ctx, q.files.InParts())
}

// Drain gives work without a remote ID time to finish before the host interrupts it.
func (q *Queue) Drain(ctx context.Context) {
	q.mu.Lock()
	q.draining = true
	active := make([]*run, 0, len(q.active))
	for _, run := range q.active {
		active = append(active, run)
	}
	q.mu.Unlock()
	for _, run := range active {
		run.mu.Lock()
		wait := run.job.RadianceID == ""
		run.mu.Unlock()
		if wait {
			select {
			case <-run.done:
			case <-ctx.Done():
				return
			}
		}
	}
}

// Running lists the jobs whose runs have not returned.
func (q *Queue) Running() []int64 {
	q.mu.Lock()
	defer q.mu.Unlock()
	return slices.Sorted(maps.Keys(q.active))
}

// launch starts a job's run, or returns nil and leaves a queued Radiance job waiting while its
// request is rewritten or another request on its model is in flight: Radiance renders every
// request it holds for a model together, so a second would make both finish late rather than the
// first sooner. A job that needs its model loaded waits while another model runs (waitsForLoad),
// Dream's waiting work also waits while anyone's own work runs or waits, and a video while an image
// it starts after waits, as every model shares the GPUs (waitsFor). A job left waiting shows why,
// and launch returns what holds it, empty where that is decided again soon. ahead are the jobs before it in this pass
// that were still being rewritten: one that is ready by now goes first.
func (q *Queue) launch(job store.Job, ahead ...int64) (*run, hold) {
	active, h := q.try(job, &companies{}, ahead)
	if active == nil {
		q.showHold(job, h)
	}
	return active, h
}

// showHold shows what holds a job that try left waiting. Callers hold q.creating and not q.mu.
func (q *Queue) showHold(job store.Job, h hold) {
	switch {
	case h == hold{}:
	case h.runs(job):
		q.showWait(job, h)
	default:
		q.showWaits([]store.Job{job}, h)
	}
}

// try is launch without showing what holds a job left waiting, which a pass does for many at once;
// kept is what the pass has read of the other waiting work.
func (q *Queue) try(job store.Job, kept *companies, ahead []int64) (*run, hold) {
	waits := job.Status == "queued" && job.RadianceID == ""
	var side bool
	var others company
	if waits && paced(job) {
		job, side = q.place(job)
		// One whose request is still being rewritten waits whatever else does, so nothing else is read.
		q.mu.Lock()
		var h *hold
		if !q.draining {
			h = q.waitsAlone(job)
		}
		q.mu.Unlock()
		if h != nil {
			return nil, *h
		}
		others = q.company(job, kept)
	}
	q.mu.Lock()
	if q.draining {
		q.mu.Unlock()
		return nil, hold{}
	}
	if waits {
		if h := q.waitsFor(job, others, ahead); h != nil {
			q.mu.Unlock()
			if h.soon {
				return nil, hold{}
			}
			return nil, *h
		}
	}
	expanded := q.expansions[job.ID]
	delete(q.expansions, job.ID)
	ctx := radiance.WithTrace(q.ctx)
	if expanded != nil {
		ctx = expanded.trace
	}
	ctx, cancel := context.WithCancel(ctx)
	active := &run{paced: paced(job), dream: job.Background(), own: ownWork(job), model: job.Model, member: job.Member, route: job.Route(), job: job, expansion: expanded,
		cancel: cancel, done: make(chan struct{}), submitted: make(chan struct{})}
	if active.paced {
		q.lastModel = active.model
		q.fleetDirty = true
		q.side, q.placed = side, time.Now()
	}
	q.active[job.ID] = active
	q.arrived.Add(1)
	q.mu.Unlock()
	if active.paced {
		q.invalidateFleet()
	}
	q.wg.Go(func() {
		defer cancel()
		if err := q.process(ctx, active); err != nil && q.ctx.Err() == nil {
			slog.Error("update generation job", "id", job.ID, "error", err)
		}
		active.mu.Lock()
		ended := active.job.Status != "queued"
		active.mu.Unlock()
		q.mu.Lock()
		if paced(job) {
			q.lastModel = active.model
			q.fleetDirty = true
		}
		if ended {
			delete(q.stopped, job.ID)
		}
		delete(q.deferred, job.ID)
		delete(q.runWaits, job.ID)
		delete(q.active, job.ID)
		close(active.done)
		q.wakeTextLocked()
		q.mu.Unlock()
		if paced(job) {
			q.invalidateFleet()
		}
		q.releaseNext()
	})
	return active, hold{}
}

// expansion is a waiting job's request as its expand hooks rewrote it.
type expansion struct {
	// start closes once run has room to rewrite it, and done once it is rewritten.
	start chan struct{}
	done  chan struct{}
	run   rewriteRun
	key   rewriteKey
	job   store.Job
	err   error
	// loading is the text model the rewrite waits on Radiance to load, until its reply begins; q.mu guards it.
	loading string
	// why is what holds that model or how far its load is, as Radiance last said; q.mu guards it.
	why string
	// trace names the job's work in Radiance's log, its rewrite and its run alike (radiance.WithTrace).
	trace context.Context
}

// expandAhead rewrites a waiting Radiance job's request, such as Chat enhancing its prompt, before
// it takes its model, so the model never waits on the rewrite. A run's prompts are rewritten side by
// side, as many as its text model takes, and copies in turn, so each reuses the first one's rewrite.
// The job starts in queue order once its model is free. q.mu is held.
func (q *Queue) expandAhead(job store.Job) {
	e := &expansion{start: make(chan struct{}), done: make(chan struct{}), trace: radiance.WithTrace(q.ctx)}
	e.run, e.key = rewriteOf(job)
	q.expansions[job.ID] = e
	q.queueRewrite(e)
	q.wg.Go(func() {
		if !job.Background() && paced(job) {
			placed, _ := q.place(job)
			q.Preload(q.ctx, cmp.Or(placed.Member, placed.Model))
		}
		select {
		case <-e.start:
		case <-q.ctx.Done():
			q.endRewrite(e)
			return
		}
		q.mu.Lock()
		stopped := q.expansions[job.ID] != e
		q.mu.Unlock()
		if stopped {
			q.endRewrite(e)
			return
		}
		q.limitRewrites(e.trace, e, job.AccountID)
		ctx, cancel := context.WithCancel(e.trace)
		unfollow := func() {}
		// asked follows the rewrite's request from the start, as Radiance says it loads the model only
		// after a keepalive; "" once the reply begins.
		asked := func(model string) {
			q.mu.Lock()
			defer q.mu.Unlock()
			unfollow()
			unfollow = q.followLoad(ctx, e, model)
		}
		loading := func(model string) {
			q.mu.Lock()
			changed := e.loading != model
			if changed {
				e.loading, e.why = model, ""
			}
			q.mu.Unlock()
			if changed {
				// Apart from the reply being read, which a release could hold up.
				q.wg.Go(q.releaseNext)
			}
		}
		rewrite := radiance.WithAsked(radiance.WithLoading(ctx, func(model string) {
			q.mu.Lock()
			held := e.loading != ""
			q.mu.Unlock()
			if !held {
				loading(model)
				// The first look may have come before the load began, so this looks again.
				asked(model)
			}
		}), asked)
		e.job, e.err = q.expanded(radiance.WithBegun(rewrite, func() { asked(""); loading("") }), job)
		cancel()
		close(e.done)
		q.endRewrite(e)
		// In queue order, as the model may have come free for an earlier job.
		q.releaseNext()
	})
}

// followLoad keeps what e waits on to what Radiance says holds model, none for "", until the returned
// func is called or ctx ends. q.mu is held.
func (q *Queue) followLoad(ctx context.Context, e *expansion, model string) (unfollow func()) {
	ctx, cancel := context.WithCancel(ctx)
	if reason := q.holdReason(model); model != "" && reason != nil {
		q.wg.Go(func() {
			FollowLoad(ctx, reason, func(why string) {
				q.mu.Lock()
				moved := why != "" && why != e.why && ctx.Err() == nil
				if moved {
					e.loading, e.why = model, why
				}
				q.mu.Unlock()
				if moved {
					q.wg.Go(q.releaseNext)
				}
			})
		})
	}
	return cancel
}

// expanding reports whether a waiting job's request is still being rewritten ahead of its model.
func (q *Queue) expanding(id int64) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.rewriting(id)
}

// rewriting is expanding with q.mu held.
func (q *Queue) rewriting(id int64) bool {
	e := q.expansions[id]
	if e == nil {
		return false
	}
	select {
	case <-e.done:
		return false
	default:
		return true
	}
}

// ownWork reports whether a job is someone's own work on Radiance, which shares its GPUs with Dream's.
func ownWork(job store.Job) bool {
	return !job.Background() && onRadiance(job)
}

// onRadiance reports whether a job runs on Radiance rather than the cloud.
func onRadiance(job store.Job) bool {
	return job.Provider == "" || job.Provider == store.ProviderRadiance
}

// ownWorkInFlight reports whether anyone's own work on Radiance is in flight or deferred;
// q.mu is held.
func (q *Queue) ownWorkInFlight() bool {
	for _, other := range q.active {
		if other.own {
			return true
		}
	}
	for _, d := range q.deferred {
		if d.own {
			return true
		}
	}
	return false
}

// pausedModels lists the models paused after failures as a JSON array. Callers must not hold q.mu.
func (q *Queue) pausedModels() string {
	q.mu.Lock()
	defer q.mu.Unlock()
	// Never null, which no model would differ from.
	models, _ := json.Marshal(slices.AppendSeq([]string{}, maps.Keys(q.paused)))
	return string(models)
}

// ownWorkWaitsDB reports whether anyone's own work waits unheld in the database. Callers must not
// hold q.mu. When the queue can't be read, Dream's work waits for a later release.
func (q *Queue) ownWorkWaitsDB() bool {
	waits, err := q.db.OwnWorkWaits(q.ctx, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read waiting work; Dream's waits", "error", err)
	}
	return waits || err != nil
}

// SetQuiet sets how long after anyone's own work last changed Dream's waiting work stays waiting,
// so a long background run doesn't start between a person's runs.
func (q *Queue) SetQuiet(quiet time.Duration) { q.quiet = quiet }

// SetOnAttend registers a hook called whenever someone is active in Studio (Attend), such as
// unifying Background's idle clock with the queue's.
func (q *Queue) SetOnAttend(fn func()) { q.onAttend = fn }

// Attend records that someone is here with no work in the queue yet: writing in the composer or
// sending Chat a message. Dream's work stays waiting for the quiet time after it, as after their work.
func (q *Queue) Attend() {
	if q != nil {
		q.attended.Store(time.Now().UnixMilli())
		if q.onAttend != nil {
			q.onAttend()
		}
	}
}

// Attended is when someone was last here without queued work, in Unix milliseconds; 0 for never.
func (q *Queue) Attended() int64 {
	if q == nil {
		return 0
	}
	return q.attended.Load()
}

// lastHere is when anyone's own work last changed or they were last here, in Unix milliseconds.
func (q *Queue) lastHere(ctx context.Context) (int64, error) {
	changed, err := q.db.OwnWorkChanged(ctx)
	return max(changed, q.attended.Load()), err
}

// Unattended reports whether nobody is here: nothing but Dream runs or waits, and nobody's own
// work changed, nor were they here, within the quiet time. Background writers use Radiance's models only then.
func (q *Queue) Unattended(ctx context.Context) bool {
	away, err := q.db.Away(ctx)
	if err != nil || !away {
		return false
	}
	if q.quiet <= 0 {
		return true
	}
	changed, err := q.lastHere(ctx)
	return err == nil && time.Since(time.UnixMilli(changed)) >= q.quiet
}

// quietHolds reports whether anyone's own work changed or they were here within the quiet time,
// and looks again once it has passed. Callers must not hold q.mu. When the queue can't be read, Dream's work waits.
func (q *Queue) quietHolds(job store.Job) bool {
	if q.quiet <= 0 {
		return false
	}
	// A job stopped for people's work waits twice as long each time, up to eight times, so it
	// starts only once the quiet is likely to last long enough for it to finish.
	q.mu.Lock()
	quiet := q.quiet << min(q.stopped[job.ID], 3)
	q.mu.Unlock()
	changed, err := q.lastHere(q.ctx)
	if err != nil {
		if q.ctx.Err() == nil {
			slog.Error("read when people's work last changed; Dream's waits", "error", err)
		}
		return true
	}
	delay := time.Until(time.UnixMilli(changed).Add(quiet))
	if delay <= 0 {
		return false
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.ctx.Err() != nil {
		return true
	}
	if q.quietCancel != nil {
		q.quietCancel()
	}
	tctx, cancel := context.WithCancel(q.ctx)
	q.quietCancel = cancel
	q.wg.Go(func() {
		defer cancel()
		if wait(tctx, delay) == nil {
			q.releaseNext()
		}
	})
	return true
}

// modelWaitsDB reports whether model's work waits unheld, its own only when ownOnly; a failed read
// counts as waiting, so the turn holds.
func (q *Queue) modelWaitsDB(model string, ownOnly bool) bool {
	waits, err := q.db.ModelWaits(q.ctx, model, ownOnly)
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read the turn's waiting work; the job waits", "model", model, "error", err)
	}
	return waits || err != nil
}

// imagesWaitDB reports whether an image waits unheld in the database that a video starts after,
// Dream's counting only for Dream's video and none its account placed after it. None does for a
// video whose load is due or whose model holds its turn, as the images wait for that model; models
// is what waitingModels read. Callers
// must not hold q.mu. When the queue can't be read, the video waits for a later release.
func (q *Queue) imagesWaitDB(video store.Job, models []store.WaitingModel) bool {
	q.mu.Lock()
	first := q.due(video.ID, models) || q.hasTurn(video.Model)
	q.mu.Unlock()
	if first {
		return false
	}
	waits, err := q.db.ImagesWait(q.ctx, video, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read waiting images; the video waits", "error", err)
	}
	return waits || err != nil
}

// dreamFinishing is how near its end a running Dream request may be and still finish when a
// person's work needs the GPUs: stopping it later would throw away more than the person waits.
const dreamFinishing = time.Minute

// yieldDream stops Dream's requests, so a person's new work has the GPUs; each goes back to wait
// as it was, counting as neither a failure nor a try. One Radiance has started finishes only when
// its progress says it ends within dreamFinishing. q.mu must not be held.
func (q *Queue) yieldDream() {
	q.mu.Lock()
	var dream []*run
	for _, other := range q.active {
		if other.dream && other.paced {
			dream = append(dream, other)
		}
	}
	q.mu.Unlock()
	for _, active := range dream {
		active.mu.Lock()
		stop := !active.finishing && !nearlyDone(active.job, active.sent)
		if stop {
			active.requeue = true
			active.cancel()
		}
		started, id := stop && !active.sent.IsZero(), active.job.ID
		active.mu.Unlock()
		if started {
			q.mu.Lock()
			q.stopped[id]++
			q.mu.Unlock()
		}
	}
}

// nearlyDone reports whether a running job's progress since it was sent says it ends within
// dreamFinishing.
func nearlyDone(job store.Job, sent time.Time) bool {
	left, ok := remaining(job, sent)
	return ok && job.Status == "running" && left < dreamFinishing
}

// remaining is how long a job sent at sent has left at its pace so far, false while that can't be told.
func remaining(job store.Job, sent time.Time) (time.Duration, bool) {
	if job.Progress <= 0 || sent.IsZero() {
		return 0, false
	}
	return time.Since(sent) * time.Duration(100-job.Progress) / time.Duration(job.Progress), true
}

// routeFull reports whether a job's route has as many runs in flight as it takes, so the job waits
// in Studio's queue, where its order holds, rather than in Radiance's or the cloud's, where its
// time counts against its request's; q.mu is held. Paced routes run one per model instead.
func (q *Queue) routeFull(job store.Job) bool {
	limit := 0
	switch {
	case job.Provider == store.ProviderCloud:
		limit = q.runLimits.Cloud
	case job.Route() == "upscale":
		limit = q.runLimits.Upscale
	case job.Route() == "audio":
		limit = q.runLimits.Audio
	}
	if limit <= 0 {
		return false
	}
	for _, other := range q.active {
		if other.route == job.Route() {
			limit--
		}
	}
	return limit <= 0
}

// RunLimits are how many upscale, audio and each kind of cloud runs may be in flight at once.
type RunLimits struct{ Upscale, Audio, Cloud int }

// LimitRuns sets how many upscale, audio and cloud runs may be in flight at once.
func (q *Queue) LimitRuns(limits RunLimits) {
	q.mu.Lock()
	q.runLimits = limits
	q.mu.Unlock()
}

// paced reports whether a job is a Radiance image or video request, which runs one per model.
func paced(job store.Job) bool {
	return job.Route() == "image" || job.Route() == "video"
}

// inFlight reports whether a Radiance request on model is in flight; q.mu is held.
func (q *Queue) inFlight(model string) bool {
	for _, other := range q.active {
		if other.paced && other.model == model {
			return true
		}
	}
	return false
}

// busyModels are the models with a Radiance request in flight.
func (q *Queue) busyModels() map[string]bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	busy := map[string]bool{}
	for _, other := range q.active {
		if other.paced {
			busy[other.model] = true
		}
	}
	return busy
}

// otherModelBusy reports whether a Radiance request on another model than job's is in flight.
func (q *Queue) otherModelBusy(job store.Job) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.otherModel(job, false) != ""
}

// otherModel is the model of a Radiance request in flight on another model than job's, counting
// only someone's own work when own is set, or empty for none; q.mu is held.
func (q *Queue) otherModel(job store.Job, own bool) string {
	for _, other := range q.active {
		if other.paced && !other.resting && other.model != job.Model && (!own || other.own) {
			return other.model
		}
	}
	return ""
}

// freeModel lets the next request on a run's model start while Studio saves the run's results.
func (q *Queue) freeModel(active *run) {
	q.mu.Lock()
	paced := active.paced
	if paced {
		q.lastModel = active.model
		q.fleetDirty = true
	}
	active.paced = false
	delete(q.deferred, active.job.ID)
	q.wakeTextLocked()
	q.mu.Unlock()
	if paced {
		q.invalidateFleet()
		q.wg.Go(q.releaseNext)
	}
}

// releaseNext starts the waiting jobs whose model is now free, the account's own work first. While a
// pass is yet to begin, as another runs, the rest leave what freed them to it, so many jobs or
// rewrites ending together take one pass.
func (q *Queue) releaseNext() {
	select {
	case q.again <- struct{}{}:
	default:
		return
	}
	q.releasing.Lock()
	defer q.releasing.Unlock()
	<-q.again
	q.mu.Lock()
	draining := q.draining
	q.mu.Unlock()
	if draining {
		return
	}
	if err := q.releaseWaiting(q.ctx, 0, q.db.ReleasableAll); err != nil && q.ctx.Err() == nil {
		slog.Error("start the next waiting job", "error", err)
	}
}

// startsOnEvent marks a provider whose request waits in Radiance's own queue until its stream's
// first event, so its job stays queued until then (Reporter.started).
type startsOnEvent interface{ startsOnEvent() }

func (q *Queue) start(active *run) (store.Job, error) {
	active.mu.Lock()
	defer active.mu.Unlock()
	job := active.job
	_, waits := q.providers[job.Route()].(startsOnEvent)
	// Why a job waited to be sent, such as for another model to finish, ends as it goes.
	sent := job.Status == "queued" && job.RadianceID == "" && job.Waiting != ""
	if job.Status == "queued" && !waits {
		job.Status, sent = "running", true
	}
	if sent {
		job.Waiting = ""
		if err := q.update(active, job, store.JobProgress); err != nil {
			return job, err
		}
	}
	return active.job, nil
}

// runWithin runs a provider until it finishes or goes its kind's deadline without a word from Radiance.
func (q *Queue) runWithin(ctx context.Context, active *run, provider Provider, job store.Job, reporter *Reporter) error {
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
	if _, waits := provider.(startsOnEvent); job.Status == "running" || waits && job.Status == "queued" {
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
			if active.expansion != nil {
				status := job.Status
				job, err = active.expansion.job, active.expansion.err
				job.Status = status
			} else {
				job, err = q.expanded(ctx, job)
			}
			// One resumed after a restart keeps the steps it was sent with.
			if err == nil && job.RadianceID == "" {
				err = q.db.SavePromptHistory(ctx, job.ID, job.History)
			}
			if err == nil {
				// A source that is gone or unreadable stays so.
				if job, err = q.withReferences(ctx, job); err != nil {
					err = Permanent{err}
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
	// startsOnEvent providers keep status="queued" until their first event arrives.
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
				return q.update(active, job, store.JobFailed)
			}
			if !slices.Contains(q.files.InParts(), job.ID) {
				if err := q.db.ForgetStart(context.WithoutCancel(q.ctx), job.ID); err != nil {
					return err
				}
			}
			job.Status, job.Progress, job.RadianceID, job.Waiting = "queued", 0, "", ""
			return q.update(active, job, store.JobQueued)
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
			return q.update(active, job, store.JobFailed)
		}
		job.Status = "cancelled"
		return q.update(active, job, store.JobCancelled)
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
				err = storageError{err}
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
		store.JobDone.Publish(q.hub.Publish, job.AccountID, job)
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
	job.Status, job.ErrorDetail, job.Temporary = "failed", radiance.Truncate(err.Error(), 2000), !permanent(err)
	job.Error, job.ErrorCode = userJobError(err)
	return q.fail(active, job, err)
}

// fail saves a run's failed job, counts cause against its model, schedules its automatic retry and
// tells the account's screens. The caller holds active.mu, which fail releases.
func (q *Queue) fail(active *run, job store.Job, cause error) error {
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
	} else if refusedAsAsked(cause) && failed.Retryable {
		held, err := q.db.HoldGroupModel(context.WithoutCancel(q.ctx), failed)
		if err != nil {
			slog.Warn("hold a run's model after its first jobs failed alike", "job", failed.ID, "error", err)
		} else if held {
			_, _ = q.publishState(context.WithoutCancel(q.ctx), failed.AccountID)
		}
	}
	store.JobFailed.Publish(q.hub.Publish, failed.AccountID, failed)
	return nil
}

// sample records how long the run's current provider took, or that it failed; active.mu is held.
// A run resumed after a restart, or refused before it was sent, has no time to record, and one
// whose result Studio couldn't keep didn't fail.
func (q *Queue) sample(active *run, err error) {
	if active.sent.IsZero() || err != nil && (Refusal(err) || storageFault(err)) {
		return
	}
	job := active.job
	q.db.AddSample(store.ModelSample{Model: job.Model, Provider: cmp.Or(job.Provider, store.ProviderRadiance), Kind: job.Kind,
		Duration: time.Since(active.sent), Succeeded: err == nil})
}

// outOfMemory, restarting and unknownModel match how Radiance and its engines word failures it gives no code.
var (
	outOfMemory  = regexp.MustCompile(`(?i)out[ _-]?of[ _-]?memory`)
	restarting   = regexp.MustCompile(`(?i)\b(?:stopping|restarting|shutting down)\b`)
	unknownModel = regexp.MustCompile(`(?i)\b(?:no|unknown) model\b`)
)

// Reason is a failure in Studio's own words, which everyday screens show as they are; Err is what
// was reported, for administrators alone.
type Reason struct {
	Text string
	Err  error
}

func (r Reason) Error() string {
	if r.Err == nil {
		return r.Text
	}
	return r.Text + ": " + r.Err.Error()
}
func (r Reason) Unwrap() error { return r.Err }

// Unwritten is a prompt a text model couldn't rewrite before its job was sent, for the reason Text
// gives. It says nothing of the job's own model, so the job runs again on that model without
// switching and doesn't count against it, and Err unwraps to nothing, or a text model that is out or
// short of memory would read as the job's being so.
type Unwritten struct {
	Text string
	Err  error
}

func (u Unwritten) Error() string { return Reason{u.Text, u.Err}.Error() }
func (u Unwritten) Unwrap() error { return Reason{Text: u.Text} }

// ErrContent is a prompt or result a provider refused for its content.
var ErrContent error = Reason{Text: "The provider refused this for its content"}

// userJobError turns a failed run's error into a plain sentence safe for everyday screens and the
// code of a failure the app acts on. A server's own words never show: what isn't known here is
// worded generally, and its report kept for administrators.
func userJobError(err error) (reason, code string) {
	response, answered := errors.AsType[*radiance.HTTPError](err)
	switch {
	case errors.Is(err, ErrContent):
		code = store.ErrorContent
	case memoryWait(err) || answered && outOfMemory.MatchString(response.Message):
		code = store.ErrorMemory
	}
	return jobReason(err, response), code
}

func jobReason(err error, response *radiance.HTTPError) string {
	if reason, ok := errors.AsType[Reason](err); ok {
		return reason.Text
	}
	if radiance.Refused(err) {
		return radiance.LoadRefusal
	}
	if response != nil {
		return responseReason(response)
	}
	if held, ok := errors.AsType[HeldError](err); ok {
		return held.Error()
	}
	switch {
	case errors.Is(err, media.ErrParts):
		return media.ErrParts.Error()
	case errors.Is(err, media.ErrJoin):
		return media.ErrJoin.Error()
	case errors.Is(err, ErrUnknownModel):
		return noModel
	case Refusal(err):
		return cmp.Or(radiance.SafeMessage(err.Error()), refusedRun)
	// These satisfy net.Error, or come wrapped in one, so they go before lost connections.
	case radiance.FileError(err):
		return "Studio could not access the media file"
	case errors.Is(err, context.DeadlineExceeded):
		return "The run timed out"
	case errors.Is(err, context.Canceled):
		return "The run was stopped"
	case hasErr[*url.Error](err), hasErr[net.Error](err), errors.Is(err, io.ErrUnexpectedEOF),
		errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.ECONNREFUSED):
		return "Studio could not reach the generator — try again in a moment"
	case hasErr[*os.SyscallError](err):
		return "Studio could not access the media file"
	case hasErr[*exec.Error](err), hasErr[*exec.ExitError](err):
		return "Studio could not process the media file"
	}
	return "Studio could not finish this run — try again or switch models"
}

const (
	noModel    = "That model isn't available right now — try another model"
	refusedRun = "The generator refused this run — check its settings"
)

// refusedSettings word a request Radiance refuses by the setting it names first, as in
// "size: 640x480 is not a size this model makes".
var refusedSettings = map[string]string{
	"guidance_scale":      "This model doesn't take that guidance",
	"loras":               "This model doesn't take one of these LoRAs",
	"num_images":          "This model doesn't make that many images at once",
	"num_inference_steps": "This model doesn't take that step count",
	"scheduler":           "This model doesn't take that scheduler",
	"size":                "This model doesn't make that size — try another size",
	"target":              "This model doesn't make that shape — try another shape",
}

// responseReason words an error Radiance answered with.
func responseReason(response *radiance.HTTPError) string {
	setting, detail, _ := strings.Cut(response.Message, ":")
	switch {
	case radiance.LoadFailure(response.Code) != "":
		return radiance.LoadFailure(response.Code)
	case response.Status == http.StatusTooManyRequests:
		return "The generator is busy right now"
	case outOfMemory.MatchString(response.Message):
		return "Out of memory — other models may hold it; try again shortly"
	case response.Status < 500 && setting == "loras" && strings.Contains(detail, "no local adapter named"):
		return "A LoRA in this request isn't installed"
	case response.Status < 500 && setting == "loras" && strings.Contains(detail, "adapters' modules"):
		return "A LoRA in this request is made for another model"
	case response.Status < 500 && refusedSettings[setting] != "":
		return refusedSettings[setting]
	case response.Status == http.StatusNotFound && unknownModel.MatchString(response.Message):
		return noModel
	case response.Status < 500:
		return refusedRun
	case restarting.MatchString(response.Message):
		return "The model is restarting — try again"
	case response.Status >= http.StatusBadGateway && response.Status <= http.StatusGatewayTimeout:
		return "The generator is temporarily unavailable — try again"
	}
	return "The generator returned an error — try again or switch models"
}

func hasErr[T error](err error) bool {
	_, ok := errors.AsType[T](err)
	return ok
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

func (q *Queue) cancelRemote(provider Provider, job store.Job) error {
	if job.RadianceID == "" {
		return nil
	}
	const attempts = 3
	var err error
	for i := range attempts {
		if i > 0 {
			if err := wait(q.ctx, time.Duration(i)*500*time.Millisecond); err != nil {
				return err
			}
		}
		ctx, cancel := context.WithTimeout(q.ctx, 5*time.Second)
		err = provider.Cancel(ctx, job)
		cancel()
		if err == nil {
			return nil
		}
	}
	return fmt.Errorf("could not cancel upstream job after %d attempts: %w", attempts, err)
}

// silent has update save a job without telling the account's screens.
var silent events.Kind[store.Job]

func (q *Queue) update(active *run, job store.Job, event events.Kind[store.Job]) error {
	updated, err := q.db.UpdateJob(context.WithoutCancel(q.ctx), job)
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
func (q *Queue) settled(job store.Job) {
	if err := q.db.ClearGroupHold(context.WithoutCancel(q.ctx), job.AccountID, job.GroupID); err != nil {
		slog.Error("clear a finished group's pause", "group", job.GroupID, "error", err)
	}
}

func wait(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
