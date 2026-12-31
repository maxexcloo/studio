package asking

import (
	"cmp"
	"context"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// call is one piece of text work and every request it took: its first try, a transient repeat, a
// reply asked for again and a turn to another model alike. Its samples are held until it ends, when
// the first takes how many more there were.
type call struct {
	job string

	mu sync.Mutex
	db *statistics.Store
	// why is why each model Chose named was picked, and now why the one being asked was.
	why map[string]statistics.ModelReason
	now statistics.ModelReason
	// requests counts what was sent, and missed what went unrecorded since the last recorded one,
	// which only counts once another follows it.
	requests, missed int
	held             []statistics.ModelSample
}

type callKey struct{}

func callOf(ctx context.Context) *call {
	c, _ := ctx.Value(callKey{}).(*call)
	return c
}

// WithCall has the requests made with ctx until done count as one call of its job, for work that
// may turn to a second model. Within a call of the same job it adds to that one. Write, Ask and
// See each start one themselves.
func WithCall(ctx context.Context) (_ context.Context, done func()) {
	if c := callOf(ctx); c != nil && c.job == Job(ctx) {
		return ctx, func() {}
	}
	c := &call{job: Job(ctx), why: map[string]statistics.ModelReason{}}
	return context.WithValue(ctx, callKey{}, c), c.end
}

type becauseKey struct{}

type because struct {
	model string
	why   statistics.ModelReason
}

// Because says why model was chosen for the calls made with ctx.
func Because(ctx context.Context, model string, why statistics.ModelReason) context.Context {
	return context.WithValue(ctx, becauseKey{}, because{model, why})
}

// Chose says why model was picked for the call ctx belongs to, by a choice that returns no ctx.
func Chose(ctx context.Context, model string, why statistics.ModelReason) {
	if c := callOf(ctx); c != nil {
		c.mu.Lock()
		c.why[model] = why
		c.mu.Unlock()
	}
}

// Asking is WithCall for a request to model, which whoever asked named unless Because or the
// assistant's choice says otherwise.
func Asking(ctx context.Context, model string) (_ context.Context, done func()) {
	ctx, done = WithCall(ctx)
	c := callOf(ctx)
	c.mu.Lock()
	defer c.mu.Unlock()
	if b, _ := ctx.Value(becauseKey{}).(because); b.model == model {
		c.now = b.why
	} else {
		c.now = cmp.Or(c.why[model], statistics.ReasonNamed)
	}
	return ctx, done
}

// miss notes a request that ran without a sample.
func miss(ctx context.Context) {
	if c := callOf(ctx); c != nil {
		c.mu.Lock()
		c.missed++
		c.mu.Unlock()
	}
}

// Record keeps how a request made with ctx ran, with its call when it did that call's job. One
// whose time ran out or whose caller stopped it isn't kept.
func Record(ctx context.Context, db *statistics.Store, s statistics.ModelSample) {
	if ctx.Err() != nil {
		miss(ctx)
		return
	}
	c := callOf(ctx)
	if c == nil || c.job != s.Kind {
		db.AddSample(s)
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.requests += 1 + c.missed
	c.missed, c.db = 0, db
	s.Reason, s.At = cmp.Or(c.now, statistics.ReasonNamed), time.Now()
	c.held = append(c.held, s)
}

func (c *call) end() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, s := range c.held {
		if i == 0 {
			s.Retries = new(c.requests - 1)
		}
		c.db.AddSample(s)
	}
	c.held, c.requests, c.missed = nil, 0, 0
}

// Recording keeps how a client's requests ran in db, each with its call (Record) and a chat request under
// its job. It is nil without a db, which a client takes as nothing to tell.
func Recording(db *statistics.Store) radiance.Samples {
	if db == nil {
		return nil
	}
	return recording{db}
}

type recording struct{ db *statistics.Store }

func (r recording) Ran(ctx context.Context, s statistics.ModelSample) {
	if s.Kind == "chat" {
		s.Kind = Job(ctx)
	}
	Record(ctx, r.db, s)
}

func (r recording) Unmeasured(ctx context.Context) { miss(ctx) }
