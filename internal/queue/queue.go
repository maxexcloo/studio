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
//
// The Queue, its lock and the Reporter a run answers to are this package. What stands without them is
// under it, each part importing only those before it (boundaries_test.go): fleet, what Radiance has
// loaded and why it holds a request; failures, why a job is refused or a run fails; capability, what a
// model's card lets a request set; jobrequest, what a job asks for, fitted to that card; and
// prompthistory, the steps its words took. Only provider, which makes the jobs Radiance runs, builds on
// the queue: it answers to the Reporter, and the queue knows it by the methods it has. Rewriting prompts
// (rewrites.go) and giving text models their turns (text.go) stay here for now, apart from scheduling
// and running.
package queue

import (
	"context"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

type Provider interface {
	Run(context.Context, jobs.Job, *Reporter) error
	Cancel(context.Context, jobs.Job) error
}

type Preview struct {
	MIME string
	Data []byte
}

type Queue struct {
	ctx         context.Context
	db          *store.Store
	fitter      jobrequest.Fitter
	reuser      jobrequest.Reuser
	files       *media.Files
	hub         *events.Hub
	prepareHook Prepare
	expandHook  Prepare
	cloudKind   func(model string) string
	// cloudResolutions are a cloud model's resolutions (SetCloud).
	cloudResolutions func(model string) []string
	providers        map[string]Provider
	// quiet is how long Dream's waiting work stays waiting after anyone's own work last changed or
	// they were last here (attended, in Unix milliseconds), and quietCancel, which q.mu guards with
	// quietUntil, cancels the timer waiting to look again at quietUntil, when the first of that work may start.
	quiet       time.Duration
	quietCancel context.CancelFunc
	quietUntil  time.Time
	attended    atomic.Int64
	onAttend    func()

	// upgradeHold keeps an account's upgrades of liked drafts waiting (SetUpgradeHold), and
	// upgradeTried is when each draft was last found impossible to upgrade; only UpgradeLiked uses it.
	upgradeHold  func(context.Context, accounts.Account) bool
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
	rewriters  func(context.Context, accounts.Account) int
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
	// gapHolds counts callers of DreamGap, whom Dream's next run waits out once its current one has ended.
	gapHolds int
	textWake chan struct{}
	// storage is set while Studio can't write to its data folder, and closes once it can (keep), looking
	// every storagePoll; q.mu guards it. saveDelays are the waits between tries at keeping a result.
	storage     chan struct{}
	storagePoll time.Duration
	saveDelays  []time.Duration
	// preloaded remembers when each concrete model was last asked to preload (Preload).
	preloaded map[string]time.Time
}

func New(ctx context.Context, db *store.Store, files *media.Files, hub *events.Hub, providers map[string]Provider) *Queue {
	q := &Queue{ctx: ctx, db: db, files: files, fitter: jobrequest.NewFitter(db, files), hub: hub, providers: providers, active: make(map[int64]*run),
		expansions: map[int64]*expansion{}, rewrites: map[rewriteRun]*rewrites{}, passed: map[string]bool{}, deferred: map[int64]deferral{}, runWaits: map[int64]runWait{}, turns: map[int64]time.Time{}, upgradeTried: map[int64]time.Time{},
		streaks: map[string]int{}, paused: map[string]time.Time{}, failedAt: map[string]time.Time{}, stopped: map[int64]int{}, textWake: make(chan struct{}), again: make(chan struct{}, 1),
		storagePoll: 10 * time.Second, saveDelays: []time.Duration{time.Second, 3 * time.Second, 10 * time.Second}, preloaded: map[string]time.Time{}}
	q.reuser = jobrequest.NewReuser(db, q.ProviderOf)
	return q
}

func (q *Queue) Resume() error {
	unfinished, err := q.db.Jobs.Unfinished(q.ctx)
	if err != nil {
		return err
	}
	if slices.ContainsFunc(unfinished, paced) {
		q.ensureFleet(q.ctx)
	}
	ids := make([]int64, len(unfinished))
	for i, job := range unfinished {
		ids[i] = job.ID
	}
	if err := q.files.KeepParts(ids); err != nil {
		slog.Warn("remove settled jobs' parts", "error", err)
	}
	// Runs already at Radiance take their models before waiting jobs ask for them; queued jobs follow affinity.
	var active, queued []jobs.Job
	for _, job := range unfinished {
		if job.Status == "queued" {
			queued = append(queued, job)
		} else {
			active = append(active, job)
		}
	}
	unfinished = append(active, q.byAffinity(queued)...)
	for _, job := range unfinished {
		if job.Status == "queued" && q.providers[job.Route()] != nil {
			held, err := q.db.Jobs.JobHeld(q.ctx, job)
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
			err = q.update(&run{job: job}, job, jobs.JobCancelled)
		case q.providers[job.Route()] == nil:
			job.Status = "failed"
			job.Error = "Studio no longer runs this kind of work"
			err = q.update(&run{job: job}, job, jobs.JobFailed)
		case job.Status == "running" && job.RadianceID == "":
			// One whose order was sent may have been bought, so only a person runs it again.
			var ordered bool
			if ordered, err = q.db.Jobs.Ordered(q.ctx, job.ID); err != nil {
				return err
			} else if ordered {
				job.Status, job.Error, job.Temporary = "failed", failures.OrderLostText(job.Kind), false
				err = q.update(&run{job: job}, job, jobs.JobFailed)
				break
			}
			// A run a restart interrupted before Radiance gave it an ID starts again, once.
			var again bool
			if again, err = q.db.Jobs.ClaimResubmit(q.ctx, job.ID); again {
				q.launch(job)
			} else if err == nil {
				job.Status = "failed"
				job.Error = "Studio restarted twice during this run — try again"
				err = q.update(&run{job: job}, job, jobs.JobFailed)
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
	return q.db.Jobs.RequeueUnsent(ctx, q.files.InParts())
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
