// Package rewrites rewrites waiting jobs' requests ahead of their models, such as Chat enhancing a prompt, so a
// model never waits on its job's rewrite. A run's prompts are rewritten side by side, as many as its text model
// takes, and copies in turn, so each reuses the first one's rewrite.
//
// The queue decides which jobs wait and when each starts. It says so here (Ahead, Drop) and asks what became of a
// rewrite (State, Take), often holding its own lock. So this never calls the queue (Hooks) with a lock held, and
// only from goroutines of its own. What a rewrite says to a text model is the hooks' it is given (Rewrite).
package rewrites

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Hooks are what a Rewriter needs of the queue.
type Hooks struct {
	// Go runs a goroutine the queue waits for as it stops.
	Go func(func())
	// Warm asks for a job's model to be loaded while its request is rewritten.
	Warm func(jobs.Job)
	// HoldReason says why Radiance holds a model's requests (fleet.HoldReason), nil without one.
	HoldReason func(model string) func(context.Context) (why, failure string)
	// Changed is told that a rewrite ended or that what it waits on changed.
	Changed func()
}

// Rewriter holds the waiting jobs' rewrites, by job, until each is taken or dropped.
type Rewriter struct {
	// Rewrite rewrites a job's request just before it runs; nil leaves each as it is. Limit says how many of an
	// account's prompts its text model may rewrite at once for one run, nil for limit. Both are set before any job.
	Rewrite func(context.Context, accounts.Account, *jobs.Job, map[string]json.RawMessage) error
	Limit   func(context.Context, accounts.Account) int

	ctx      context.Context
	accounts *accounts.Store
	fitter   jobrequest.Fitter
	hooks    Hooks

	mu       sync.Mutex
	rewrites map[int64]*rewrite
	// queues are each run's requests still to be rewritten.
	queues map[run]*queue
}

// New makes a Rewriter whose rewrites end with ctx.
func New(ctx context.Context, from *accounts.Store, fitter jobrequest.Fitter, hooks Hooks) *Rewriter {
	return &Rewriter{ctx: ctx, accounts: from, fitter: fitter, hooks: hooks, rewrites: map[int64]*rewrite{}, queues: map[run]*queue{}}
}

// rewrite is one waiting job's.
type rewrite struct {
	// start closes once its run has room to rewrite it, and done once it is rewritten.
	start chan struct{}
	done  chan struct{}
	run   run
	key   key
	job   jobs.Job
	err   error
	// loading is the text model it waits on Radiance to load, until the reply begins; Rewriter.mu guards it.
	loading string
	// why is what holds that model or how far its load is, as Radiance last said; Rewriter.mu guards it.
	why string
	// trace names the job's work in Radiance's log, its rewrite and its run alike (radiance.WithTrace).
	trace context.Context
	// cancel ends the rewrite alone, under way or yet to start.
	cancel context.CancelFunc
}

func (e *rewrite) rewritten() bool {
	select {
	case <-e.done:
		return true
	default:
		return false
	}
}

// State is how far a job's rewrite is.
type State struct {
	// Rewriting is false once it is ready to take.
	Rewriting bool
	// Loading is the text model it waits on Radiance to load, "" for none, and Why what holds that, if known.
	Loading, Why string
}

// Rewritten is a job as it runs, or why it can't, and the context that names its work in Radiance's log.
type Rewritten struct {
	Job   jobs.Job
	Err   error
	Trace context.Context
}

// Ahead begins to rewrite a waiting job's request, or puts it behind its run's others. It reports whether it did,
// and not where the job already has a rewrite or none are made.
func (r *Rewriter) Ahead(job jobs.Job) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.Rewrite == nil || r.rewrites[job.ID] != nil {
		return false
	}
	e := &rewrite{start: make(chan struct{}), done: make(chan struct{}), trace: radiance.WithTrace(r.ctx)}
	ctx, cancel := context.WithCancel(e.trace)
	e.cancel = cancel
	e.run, e.key = kindOf(job)
	r.rewrites[job.ID] = e
	r.enqueue(e)
	r.hooks.Go(func() {
		defer cancel()
		r.hooks.Warm(job)
		select {
		case <-e.start:
		case <-ctx.Done():
		}
		r.mu.Lock()
		stopped := r.rewrites[job.ID] != e || ctx.Err() != nil
		r.mu.Unlock()
		if stopped {
			r.end(e)
			return
		}
		r.limit(ctx, e, job.AccountID)
		e.job, e.err = r.Now(r.followed(ctx, e), job)
		cancel()
		close(e.done)
		r.end(e)
		// In queue order, as the model may have come free for an earlier job.
		r.hooks.Changed()
	})
	return true
}

// State is how far a job's rewrite is, false where it has none.
func (r *Rewriter) State(id int64) (State, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e := r.rewrites[id]
	if e == nil {
		return State{}, false
	}
	return State{Rewriting: !e.rewritten(), Loading: e.loading, Why: e.why}, true
}

// Rewriting reports whether a job's request is still being rewritten.
func (r *Rewriter) Rewriting(id int64) bool {
	s, _ := r.State(id)
	return s.Rewriting
}

// Take hands over a starting job's rewrite and forgets it, false where it has none that is finished. One still
// under way is dropped, as the job runs without it, such as one that no longer waits for Radiance: kept, it could
// be handed over stale were the job to wait again.
func (r *Rewriter) Take(id int64) (Rewritten, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e := r.rewrites[id]
	// Asked before it is dropped, which has one under way end at once, with the error of its being cancelled.
	finished := e != nil && e.rewritten()
	r.drop(id)
	if !finished {
		return Rewritten{}, false
	}
	return Rewritten{e.job, e.err, e.trace}, true
}

// Drop ends a cancelled job's rewrite, under way or yet to start, and forgets it.
func (r *Rewriter) Drop(id int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.drop(id)
}

// drop is Drop with r.mu held. A finished one has nothing left to end.
func (r *Rewriter) drop(id int64) {
	if e := r.rewrites[id]; e != nil {
		e.cancel()
		delete(r.rewrites, id)
	}
}

// followed is ctx for e's rewrite, which keeps what e waits on to the text model Radiance loads for it.
func (r *Rewriter) followed(ctx context.Context, e *rewrite) context.Context {
	unfollow := func() {}
	// asked follows the rewrite's request from the start, as Radiance says it loads the model only
	// after a keepalive; "" once the reply begins.
	asked := func(model string) {
		reason := r.hooks.HoldReason(model)
		r.mu.Lock()
		defer r.mu.Unlock()
		unfollow()
		var following context.Context
		following, unfollow = context.WithCancel(ctx)
		if model != "" && reason != nil {
			r.hooks.Go(func() { r.follow(following, e, model, reason) })
		}
	}
	loading := func(model string) {
		r.mu.Lock()
		changed := e.loading != model
		if changed {
			e.loading, e.why = model, ""
		}
		r.mu.Unlock()
		if changed {
			// Apart from the reply being read, which a release could hold up.
			r.hooks.Go(r.hooks.Changed)
		}
	}
	rewrite := radiance.WithAsked(radiance.WithLoading(ctx, func(model string) {
		r.mu.Lock()
		held := e.loading != ""
		r.mu.Unlock()
		if !held {
			loading(model)
			// The first look may have come before the load began, so this looks again.
			asked(model)
		}
	}), asked)
	return radiance.WithBegun(rewrite, func() { asked(""); loading("") })
}

// follow keeps what e waits on to what Radiance says holds model, until ctx ends.
func (r *Rewriter) follow(ctx context.Context, e *rewrite, model string, reason func(context.Context) (why, failure string)) {
	fleet.FollowLoad(ctx, reason, func(why string) {
		r.mu.Lock()
		moved := why != "" && why != e.why && ctx.Err() == nil
		if moved {
			e.loading, e.why = model, why
		}
		r.mu.Unlock()
		if moved {
			r.hooks.Go(r.hooks.Changed)
		}
	})
}

func kindOf(job jobs.Job) (run, key) {
	var params struct {
		Prompt   string `json:"prompt"`
		Negative string `json:"negative_prompt"`
	}
	// One that can't be read fails as it is rewritten.
	_ = json.Unmarshal(job.Request, &params)
	writes := job.Enhance != "" || slices.ContainsFunc(job.EnhanceAddOns, settings.AddOnWrites)
	return run{job.RewriteRun(), writes}, key{job.Model, job.Enhance, strings.Join(job.EnhanceAddOns, ","), params.Prompt, params.Negative}
}
