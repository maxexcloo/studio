// Package upkeep decides when Studio's background AI work may go, so it yields to people on a shared Radiance:
// one embedding and one of anything else at a time, only where the fleet has room, looking at pictures inside
// its hours or while nobody is here, by turns with Dream, and in the gaps between Dream's runs.
//
// It sends nothing itself. What the work is stays out, with whoever hands it over: a caption, a review of a
// Dream image, an embedding, a text model's words. So does the queue of generation jobs, which paces its own.
package upkeep

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Backoff spaces retries while Radiance is busy: each delay doubles from Min up to Max, less up
// to a fifth at random so workers don't retry in step, and is never shorter than Retry-After.
type Backoff struct {
	Min, Max time.Duration
	step     time.Duration
	// jitter returns a fraction in [0, 1).
	jitter func() float64
}

// Fail returns how long to wait after err.
func (b *Backoff) Fail(err error) time.Duration {
	b.step = min(max(2*b.step, b.Min), b.Max)
	delay := b.step - time.Duration(b.jitter()*float64(b.step)/5)
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		delay = max(delay, response.RetryAfter)
	}
	return delay
}

// Reset ends a backoff, reporting whether there was one.
func (b *Backoff) Reset() bool {
	backing := b.step > 0
	b.step = 0
	return backing
}

// Work is the kind of background request: an embedding or a short text reply is cheap, a vision
// reply is not.
type Work int

const (
	Embedding Work = iota
	Vision
	Text
)

// lane is background work that takes turns, one request at a time, and backs off together.
type lane struct {
	turn    chan struct{}
	backoff Backoff
	until   time.Time
}

func newLane() lane {
	return lane{turn: make(chan struct{}, 1), backoff: Backoff{Min: 20 * time.Second, Max: 5 * time.Minute, jitter: rand.Float64}}
}

// Background paces Studio's background AI work so it yields to people on a shared Radiance: one
// embedding request and one of anything else at a time, so a vector never waits out a caption, only
// to a model the fleet shows resident while no model is loading, waiting for room or waited for
// (vision also only while no model runs anything, and inside the window or once nobody has used
// Studio for the idle time), at most the rate cap between them, and each backing off while Radiance
// is busy. A model that failed to load holds nothing, whatever waits for it. Only an embedding or
// vision model may load, and only while that evicts nothing, except that inside a set window vision
// work may have Radiance park idle models for it. Inside a task's hours it also takes turns with
// Dream (takeTurn), which otherwise keeps the fleet busy without end. It waits while the fleet can't
// be read. Work for a cloud model goes through cloud instead, which has its own turns, rate cap and
// backoff and no fleet to wait for.
type Background struct {
	load   func(context.Context) (radiance.Fleet, error)
	cloud  *Background
	window Window
	// idle opens the window to vision work once Studio has been quiet this long; zero never does.
	idle    atomic.Int64
	touched atomic.Int64
	spacing time.Duration
	// poll is the longest wait before looking again: at a busy fleet, or for the window to open.
	poll time.Duration
	now  func() time.Time

	// mu guards what follows, but not the lanes' turns.
	mu           sync.Mutex
	embeds, rest lane
	// embedder is the model that last made embeddings, whose moments vision work doesn't wait out.
	embedder string
	last     time.Time
	blind    bool
	// wake closes and swaps when a GPU job finishes so fleet-blocked background work retries at once.
	wake chan struct{}
	// held is why each model's background work of each kind last waited, until it goes again.
	held map[heldKey]string
	// refusal is why the last request failed for anything but a busy server; "" once one succeeds.
	refusal string

	// Between holds Dream's next run and waits out its current one, until release
	// (queue.BetweenDream); nil never does.
	Between func(ctx context.Context) (release func(), ok bool)
	// Gap waits for the gap between two of Dream's runs and holds the next until release (queue.DreamGap), for InGap;
	// nil has none.
	Gap func(ctx context.Context) (release func(), ok bool)
	// Refresh has the next reading of the fleet made afresh (Client.InvalidateFleet), as one may be two seconds old;
	// nil trusts the last.
	Refresh func()
	// gap is the one awaited or open now, nil without.
	gap *gap
	// hours are the tasks' own windows; a task without one keeps window.
	hours map[Task]Window
	// waiting are the requests in Do, and running the tasks whose request Radiance has.
	waiting map[*waiter]bool
	running map[Task]bool
	// ranTask is the task whose request last ended.
	ranTask Task
	// asking is set while a turn waits out Dream's run, and release ends one taken. nextTurn is when
	// the next may be asked for, and lapse ends a turn nothing has used for poll.
	asking   bool
	release  func()
	nextTurn time.Time
	lapse    *time.Timer
	// catching opens every task's hours until nothing waits (CatchUp).
	catching bool
}

func New(load func(context.Context) (radiance.Fleet, error), window Window, perMinute int) *Background {
	b := newBackground(load, window, perMinute)
	b.cloud = newBackground(nil, Window{}, perMinute)
	b.Touch()
	return b
}

func newBackground(load func(context.Context) (radiance.Fleet, error), window Window, perMinute int) *Background {
	perMinute = max(perMinute, 1)
	return &Background{
		load: load, window: window, spacing: time.Minute / time.Duration(perMinute),
		embeds: newLane(), rest: newLane(),
		poll: 30 * time.Second, now: time.Now, wake: make(chan struct{}), held: map[heldKey]string{}, running: map[Task]bool{},
	}
}

// lane is the lane work goes in.
func (b *Background) lane(work Work) *lane {
	if work == Embedding {
		return &b.embeds
	}
	return &b.rest
}

// Wake nudges background workers waiting on a busy Radiance fleet so they re-check immediately
// once a job ends rather than waiting out the full poll interval.
func (b *Background) Wake() {
	if b == nil {
		return
	}
	b.mu.Lock()
	if b.wake != nil {
		close(b.wake)
		b.wake = make(chan struct{})
	}
	b.mu.Unlock()
}

func (b *Background) wakeChan() <-chan struct{} {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.wake == nil {
		b.wake = make(chan struct{})
	}
	return b.wake
}

// Do runs call, one request of background work for model, once it may go. It returns
// call's error, or ctx's while waiting. It holds its lane's turn while it reads the fleet, so the
// fleet never shows that lane's own requests, but not while it waits.
func (b *Background) Do(ctx context.Context, work Work, model string, call func(context.Context) error) error {
	if b.cloud != nil && modelnames.IsCloud(model) {
		return b.cloud.Do(ctx, work, model, call)
	}
	if gapOf(ctx) != nil {
		return b.doInGap(ctx, work, model, call)
	}
	lane := b.lane(work)
	w := b.join(ctx, work)
	defer b.leave(w)
	for {
		select {
		case lane.turn <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		wake := b.wakeChan()
		wait, why := b.wait(ctx, work)
		paced := wait > 0
		if paced {
			// Pacing and a closed window end by themselves, or by CatchUp.
		} else if wait, why = b.behind(w); wait == 0 && b.load != nil {
			var stuck bool
			wait, why, stuck = b.check(ctx, work, model)
			b.mu.Lock()
			w.stuck = stuck
			b.mu.Unlock()
			if wait == 0 {
				// The fleet may be free only because a turn began while it was read, which has an order.
				wait, why = b.behind(w)
			}
		}
		if wait == 0 {
			break
		}
		<-lane.turn
		if why != "" {
			b.hold(model, work, why)
		}
		if !paced && !w.stuck && b.takeTurn(ctx, w.task) {
			continue
		}
		timer := time.NewTimer(min(wait, b.look()))
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-wake:
			timer.Stop()
		case <-timer.C:
		}
	}
	defer func() { <-lane.turn }()
	b.hold(model, work, "")
	b.mu.Lock()
	if work == Embedding {
		b.embedder = model
	}
	if w.task != "" {
		b.running[w.task] = true
	}
	b.mu.Unlock()
	err := call(radiance.WithBackground(ctx))
	b.finish(lane, w.task, err)
	return err
}

func (b *Background) join(ctx context.Context, work Work) *waiter {
	w := &waiter{task: taskOf(ctx, work), vision: work == Vision}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.waiting == nil {
		b.waiting = map[*waiter]bool{}
	}
	b.waiting[w] = true
	return w
}

// leave takes a request out and wakes those behind it.
func (b *Background) leave(w *waiter) {
	b.mu.Lock()
	delete(b.waiting, w)
	behind := len(b.waiting) > 0 && w.task != ""
	b.mu.Unlock()
	if behind {
		b.Wake()
	}
}

// look is the longest wait before looking again, shorter during a turn, which holds Dream.
func (b *Background) look() time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.release != nil {
		return b.poll / 6
	}
	return b.poll
}

// CloudRefusal is why the cloud gateway refused its last background request, in words for an
// administrator; "" once it answers one.
func (b *Background) CloudRefusal() string {
	b.cloud.mu.Lock()
	defer b.cloud.mu.Unlock()
	return b.cloud.refusal
}

// NextOpen is when the window next opens, or zero while it is open or unset.
func (b *Background) NextOpen() time.Time {
	return b.window.Next(b.now())
}

// LastClose is when the night's work last ended: of the window and dream, Dream's own hours, the close
// with the longer wait until the other opens, which is the later where they overlap. Hours that never
// close don't count, and with neither set it is the last midnight.
func (b *Background) LastClose(dream Window) time.Time {
	var window Window
	now := time.Now()
	if b != nil {
		window, now = b.window, b.now()
	}
	closed, dreamClosed := window.lastClose(now), dream.lastClose(now)
	if dream.From == dream.To {
		return closed
	}
	// Next is the zero time while the other is still open, which makes the wait negative.
	if window.From == window.To || window.Next(dreamClosed).Sub(dreamClosed) > dream.Next(closed).Sub(closed) {
		return dreamClosed
	}
	return closed
}

// InWindow reports whether a window is set and open.
func (b *Background) InWindow() bool {
	return b.window.Location != nil && b.window.From != b.window.To && b.window.Open(b.now())
}

// SetIdle sets how long Studio must be unused before vision work runs outside the window.
func (b *Background) SetIdle(idle time.Duration) { b.idle.Store(int64(idle)) }

// Touch records that someone is using Studio.
func (b *Background) Touch() {
	if b != nil {
		b.touched.Store(b.now().UnixNano())
	}
}

// IdleFor reports whether nobody has used Studio for at least d.
func (b *Background) IdleFor(d time.Duration) bool {
	if b == nil || d <= 0 {
		return true
	}
	return b.now().Sub(time.Unix(0, b.touched.Load())) >= d
}

// open reports whether task's vision work may run now: inside its hours, or once Studio has been
// unused for the idle time; b.mu is held.
func (b *Background) open(now time.Time, task Task) bool {
	idle := time.Duration(b.idle.Load())
	return b.catching || b.hoursOf(task).Open(now) || idle > 0 && now.Sub(time.Unix(0, b.touched.Load())) >= idle
}

type heldKey struct {
	model string
	work  Work
}

// hold logs why model's background work of a kind waits, or that it goes again, once each time it
// changes. Kinds are apart, as one model's text work may go while its vision work waits.
func (b *Background) hold(model string, work Work, why string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	key := heldKey{model, work}
	if b.held[key] == why {
		return
	}
	b.held[key] = why
	if why == "" {
		slog.Info("Background AI work goes", "model", model)
	} else {
		slog.Info("Background AI work waits", "model", model, "reason", why)
	}
}

// wait is how long work has to wait before it may ask the fleet, and why when it is not pacing.
func (b *Background) wait(ctx context.Context, work Work) (time.Duration, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	wait := max(b.lane(work).until.Sub(now), 0)
	// A turn holds Dream, so its requests follow each other at once.
	if b.release == nil {
		wait = max(wait, b.last.Add(b.spacing).Sub(now))
	}
	if work == Vision && !b.open(now, taskOf(ctx, work)) {
		return max(wait, b.poll), "outside the window"
	}
	return wait, ""
}

func (b *Background) finish(lane *lane, task Task, err error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.last = b.now()
	b.ranTask = task
	delete(b.running, task)
	if b.release != nil || b.catching {
		b.lapseLocked()
	}
	server := "Radiance"
	if b.load == nil {
		server = "The cloud gateway"
		if !errors.Is(err, context.Canceled) {
			b.refusal = refusalReason(err)
		}
	}
	switch {
	case errors.Is(err, context.Canceled):
	case radiance.Busy(err):
		starting := lane.backoff.step == 0
		delay := lane.backoff.Fail(err)
		lane.until = b.last.Add(delay)
		if starting {
			slog.Warn(server+" can't take background AI work now; it backs off", "error", err, "retry", delay)
		}
	default:
		if lane.backoff.Reset() {
			slog.Info(server + " has room again; background AI work resumes")
		}
	}
}

// refusalReason says why the cloud gateway refused a request, without its raw error; "" for a success
// or a server that is only busy.
func refusalReason(err error) string {
	response, ok := errors.AsType[*radiance.HTTPError](err)
	switch {
	case !ok:
		return ""
	case response == radiance.ErrNoGateway, response.Message == radiance.BillingErrorMessage:
		return response.Message
	case !response.Withheld:
		if radiance.Busy(err) {
			return ""
		}
		return "The cloud provider refused an item"
	}
	switch response.Status {
	case http.StatusUnauthorized:
		return "The cloud gateway doesn't accept Studio's key"
	case http.StatusForbidden:
		return "The cloud gateway doesn't allow Studio's key this embedding model"
	case http.StatusBadGateway, http.StatusGatewayTimeout:
		return radiance.GatewayErrorMessage
	}
	return "The cloud gateway can't make embeddings of text and images with this model"
}
