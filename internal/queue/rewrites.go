package queue

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// rewriteLimit is how many of a run's prompts are rewritten at once where nothing says how many the
// text model takes (SetRewriters).
const rewriteLimit = 6

// rewriteRun is the jobs whose requests are rewritten in turn: a run's (store.Job.RewriteRun), those a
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
func (q *Queue) SetRewriters(limit func(context.Context, store.Account) int) { q.rewriters = limit }

func rewriteOf(job store.Job) (rewriteRun, rewriteKey) {
	var params struct {
		Prompt   string `json:"prompt"`
		Negative string `json:"negative_prompt"`
	}
	// One that can't be read fails as it is rewritten.
	_ = json.Unmarshal(job.Request, &params)
	writes := job.Enhance != "" || slices.ContainsFunc(job.EnhanceAddOns, func(id string) bool { return id != store.AddOnGuides })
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
	a, err := q.db.EnabledAccount(ctx, account)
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
