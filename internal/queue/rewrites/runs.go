package rewrites

import (
	"context"
	"slices"
)

// limit is how many of a run's prompts are rewritten at once where nothing says how many the text model takes
// (Rewriter.Limit).
const limit = 6

// run is the jobs whose requests are rewritten in turn: a run's (jobs.Job.RewriteRun), those a
// text model writes apart from those only the Library completes, which never wait for one.
type run struct {
	id     int64
	writes bool
}

// key is what makes two of a run's jobs copies, whose second waits to reuse the first's rewrite.
// Models that share a prompting guide share it too, which only the assistant can tell (enhanceMemo).
type key struct{ model, enhance, addOns, prompt, negative string }

// queue is a run's requests still to be rewritten, in queue order, and the ones under way, at
// most limit.
type queue struct {
	limit   int
	waiting []*rewrite
	writing map[key]bool
}

// enqueue puts e behind its run's others, starting it if it may go now. r.mu is held.
func (r *Rewriter) enqueue(e *rewrite) {
	q := r.queues[e.run]
	if q == nil {
		q = &queue{limit: 1, writing: map[key]bool{}}
		// The first rewrite learns how many may go at once (Rewriter.limit).
		if e.run.writes && r.Limit == nil {
			q.limit = limit
		}
		r.queues[e.run] = q
	}
	q.waiting = append(q.waiting, e)
	q.next()
}

// next starts the waiting rewrites there is room for, in order, passing over copies of one under
// way. Rewriter.mu is held.
func (q *queue) next() {
	q.waiting = slices.DeleteFunc(q.waiting, func(e *rewrite) bool {
		if len(q.writing) >= q.limit || q.writing[e.key] {
			return false
		}
		q.writing[e.key] = true
		close(e.start)
		return true
	})
}

// limit sets how many of e's run may be rewritten at once, as its text model is now.
func (r *Rewriter) limit(ctx context.Context, e *rewrite, account int64) {
	if !e.run.writes || r.Limit == nil {
		return
	}
	a, err := r.accounts.EnabledAccount(ctx, account)
	if err != nil {
		// The rewrite itself reports it.
		return
	}
	most := max(1, r.Limit(ctx, a))
	r.mu.Lock()
	defer r.mu.Unlock()
	q := r.queues[e.run]
	q.limit = most
	q.next()
}

// end takes e out of its run, whether it was rewritten or never started, and lets the next go.
func (r *Rewriter) end(e *rewrite) {
	r.mu.Lock()
	defer r.mu.Unlock()
	q := r.queues[e.run]
	if i := slices.Index(q.waiting, e); i >= 0 {
		q.waiting = slices.Delete(q.waiting, i, i+1)
	} else {
		delete(q.writing, e.key)
	}
	q.next()
	if len(q.waiting)+len(q.writing) == 0 {
		delete(r.queues, e.run)
	}
}
