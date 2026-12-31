package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// rewriteLimit is how many of a run's prompts are rewritten at once where nothing says how many the
// text model takes (SetRewriters).
const rewriteLimit = 6

// rewriteRun is the jobs whose requests are rewritten in turn: a run's (jobs.Job.RewriteRun), those a
// text model writes apart from those only the Library completes, which never wait for one.
type rewriteRun struct {
	run    int64
	writes bool
}

// rewriteKey is what makes two of a run's jobs copies, whose second waits to reuse the first's rewrite.
// Models that share a prompting guide share it too, which only the assistant can tell (enhanceMemo).
type rewriteKey struct{ model, enhance, addOns, prompt, negative string }

// rewrites are a run's requests still to be rewritten, in queue order, and the ones under way, at
// most limit.
type rewrites struct {
	limit   int
	waiting []*expansion
	writing map[rewriteKey]bool
}

// SetRewriters sets what says how many of an account's prompts its text model may rewrite at once
// for one run.
func (q *Queue) SetRewriters(limit func(context.Context, accounts.Account) int) { q.rewriters = limit }

// SetExpand sets the hooks that rewrite a job's request just before it runs, in order, such as
// Chat enhancing the prompt and Library adding LoRA triggers and negatives. The stored
// request keeps what the person typed.
func (q *Queue) SetExpand(hooks ...Prepare) { q.expandHook = chain(hooks) }

// expanded is a job as it runs, its request rewritten by the expand hooks and its history up to what
// is sent.
func (q *Queue) expanded(ctx context.Context, job jobs.Job) (jobs.Job, error) {
	job.History = job.History.Before()
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	// Before the rewrite, which would send it to a text model, and after it, as it may add to it.
	if err := q.fitter.CheckWords(ctx, job.AccountID, job, params); err != nil {
		return job, err
	}
	if q.expandHook == nil {
		return job, nil
	}
	a, err := q.db.Accounts.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return job, err
	}
	if err := q.fitter.SplitClip(ctx, job, params); err != nil {
		return job, err
	}
	if err := q.expandHook(forWork(ctx), a, &job, params); err != nil {
		return job, err
	}
	if err := q.fitter.CheckWords(ctx, job.AccountID, job, params); err != nil {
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

func rewriteOf(job jobs.Job) (rewriteRun, rewriteKey) {
	var params struct {
		Prompt   string `json:"prompt"`
		Negative string `json:"negative_prompt"`
	}
	// One that can't be read fails as it is rewritten.
	_ = json.Unmarshal(job.Request, &params)
	writes := job.Enhance != "" || slices.ContainsFunc(job.EnhanceAddOns, func(id string) bool { return id != settings.AddOnGuides })
	return rewriteRun{job.RewriteRun(), writes}, rewriteKey{job.Model, job.Enhance, strings.Join(job.EnhanceAddOns, ","), params.Prompt, params.Negative}
}

// queueRewrite puts e behind its run's others, starting it if it may go now. q.mu is held.
func (q *Queue) queueRewrite(e *expansion) {
	r := q.rewrites[e.run]
	if r == nil {
		r = &rewrites{limit: 1, writing: map[rewriteKey]bool{}}
		// The first rewrite learns how many may go at once (limitRewrites).
		if e.run.writes && q.rewriters == nil {
			r.limit = rewriteLimit
		}
		q.rewrites[e.run] = r
	}
	r.waiting = append(r.waiting, e)
	r.next()
}

// next starts the waiting rewrites there is room for, in order, passing over copies of one under
// way. q.mu is held.
func (r *rewrites) next() {
	r.waiting = slices.DeleteFunc(r.waiting, func(e *expansion) bool {
		if len(r.writing) >= r.limit || r.writing[e.key] {
			return false
		}
		r.writing[e.key] = true
		close(e.start)
		return true
	})
}

// limitRewrites sets how many of e's run may be rewritten at once, as its text model is now.
func (q *Queue) limitRewrites(ctx context.Context, e *expansion, account int64) {
	if !e.run.writes || q.rewriters == nil {
		return
	}
	a, err := q.db.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		// The rewrite itself reports it.
		return
	}
	limit := max(1, q.rewriters(ctx, a))
	q.mu.Lock()
	defer q.mu.Unlock()
	r := q.rewrites[e.run]
	r.limit = limit
	r.next()
}

// endRewrite takes e out of its run, whether it was rewritten or never started, and lets the next go.
func (q *Queue) endRewrite(e *expansion) {
	q.mu.Lock()
	defer q.mu.Unlock()
	r := q.rewrites[e.run]
	if i := slices.Index(r.waiting, e); i >= 0 {
		r.waiting = slices.Delete(r.waiting, i, i+1)
	} else {
		delete(r.writing, e.key)
	}
	r.next()
	if len(r.waiting)+len(r.writing) == 0 {
		delete(q.rewrites, e.run)
	}
}

// expansion is a waiting job's request as its expand hooks rewrote it.
type expansion struct {
	// start closes once run has room to rewrite it, and done once it is rewritten.
	start chan struct{}
	done  chan struct{}
	run   rewriteRun
	key   rewriteKey
	job   jobs.Job
	err   error
	// loading is the text model the rewrite waits on Radiance to load, until its reply begins; q.mu guards it.
	loading string
	// why is what holds that model or how far its load is, as Radiance last said; q.mu guards it.
	why string
	// trace names the job's work in Radiance's log, its rewrite and its run alike (radiance.WithTrace).
	trace context.Context
	// cancel ends the rewrite alone, under way or yet to start.
	cancel context.CancelFunc
}

// stopRewrite drops a cancelled job's rewrite, ending it. q.mu is held.
func (q *Queue) stopRewrite(id int64) {
	if e := q.expansions[id]; e != nil {
		e.cancel()
		delete(q.expansions, id)
	}
}

// expandAhead rewrites a waiting Radiance job's request, such as Chat enhancing its prompt, before
// it takes its model, so the model never waits on the rewrite. A run's prompts are rewritten side by
// side, as many as its text model takes, and copies in turn, so each reuses the first one's rewrite.
// The job starts in queue order once its model is free. q.mu is held.
func (q *Queue) expandAhead(job jobs.Job) {
	e := &expansion{start: make(chan struct{}), done: make(chan struct{}), trace: radiance.WithTrace(q.ctx)}
	ctx, cancel := context.WithCancel(e.trace)
	e.cancel = cancel
	e.run, e.key = rewriteOf(job)
	q.expansions[job.ID] = e
	q.queueRewrite(e)
	q.wg.Go(func() {
		defer cancel()
		if !job.Background() && paced(job) {
			placed, _ := q.place(job)
			q.Preload(q.ctx, cmp.Or(placed.Member, placed.Model))
		}
		select {
		case <-e.start:
		case <-ctx.Done():
		}
		q.mu.Lock()
		stopped := q.expansions[job.ID] != e || ctx.Err() != nil
		q.mu.Unlock()
		if stopped {
			q.endRewrite(e)
			return
		}
		q.limitRewrites(ctx, e, job.AccountID)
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
			fleet.FollowLoad(ctx, reason, func(why string) {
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
