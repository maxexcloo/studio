package radiance

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/url"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Busy reports whether err means Radiance or the cloud gateway is busy (429, 503), did not answer or
// can't serve the model at all, so the request should wait rather than count against what it was for.
func Busy(err error) bool {
	if response, ok := errors.AsType[*HTTPError](err); ok {
		return response.Status == 429 || response.Status == 503 || response.Withheld
	}
	_, transport := errors.AsType[*url.Error](err)
	return transport || errors.Is(err, errSilent) || errors.Is(err, context.DeadlineExceeded)
}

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
	if response, ok := errors.AsType[*HTTPError](err); ok {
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

// Window is a daily span of local time from From to To after midnight, crossing midnight when To
// is earlier. The zero Window is the whole day.
type Window struct {
	From, To time.Duration
	Location *time.Location
}

func (w Window) open(now time.Time) bool {
	if w.Location == nil || w.From == w.To {
		return true
	}
	hour, minute, second := now.In(w.Location).Clock()
	at := time.Duration(hour)*time.Hour + time.Duration(minute)*time.Minute + time.Duration(second)*time.Second
	if w.From < w.To {
		return w.From <= at && at < w.To
	}
	return at >= w.From || at < w.To
}

// next is when the window next opens, or zero while it is open or unset.
func (w Window) next(now time.Time) time.Time {
	if w.open(now) {
		return time.Time{}
	}
	local := now.In(w.Location)
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, w.Location).Add(w.From)
	if !start.After(now) {
		start = time.Date(local.Year(), local.Month(), local.Day()+1, 0, 0, 0, 0, w.Location).Add(w.From)
	}
	return start
}

// lastClose is when the window last closed, or the last midnight for a whole-day window.
func (w Window) lastClose(now time.Time) time.Time {
	location, to := w.Location, w.To
	if location == nil || w.From == w.To {
		location, to = time.Local, 0
	}
	local := now.In(location)
	end := time.Date(local.Year(), local.Month(), local.Day(), 0, int(to.Minutes()), 0, 0, location)
	if end.After(now) {
		end = time.Date(local.Year(), local.Month(), local.Day()-1, 0, int(to.Minutes()), 0, 0, location)
	}
	return end
}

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
// work may have Radiance park idle models for it. It waits while the fleet can't be read. Work for
// a cloud model goes through cloud instead, which has its own turn, rate cap and backoff and no
// fleet to wait for.
type Background struct {
	load   func(context.Context) (Fleet, error)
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
}

func NewBackground(load func(context.Context) (Fleet, error), window Window, perMinute int) *Background {
	b := newBackground(load, window, perMinute)
	b.cloud = newBackground(nil, Window{}, perMinute)
	b.Touch()
	return b
}

func newBackground(load func(context.Context) (Fleet, error), window Window, perMinute int) *Background {
	perMinute = max(perMinute, 1)
	return &Background{
		load: load, window: window, spacing: time.Minute / time.Duration(perMinute),
		embeds: newLane(), rest: newLane(),
		poll: 30 * time.Second, now: time.Now, wake: make(chan struct{}), held: map[heldKey]string{},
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
	if b.cloud != nil && CloudModel(model) {
		return b.cloud.Do(ctx, work, model, call)
	}
	lane := b.lane(work)
	for {
		select {
		case lane.turn <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		wait, why := b.wait(work)
		fleetWait := false
		if wait == 0 && b.load != nil {
			wait, why = b.check(ctx, work, model)
			fleetWait = wait > 0
		}
		if wait == 0 {
			break
		}
		var wake <-chan struct{}
		if fleetWait {
			wake = b.wakeChan()
		}
		<-lane.turn
		if why != "" {
			b.hold(model, work, why)
		}
		timer := time.NewTimer(min(wait, b.poll))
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
	if work == Embedding {
		b.mu.Lock()
		b.embedder = model
		b.mu.Unlock()
	}
	err := call(WithBackground(ctx))
	b.finish(lane, err)
	return err
}

// ErrHeld means a request can't go without making other work wait.
var ErrHeld = errors.New("the model is busy or has no room")

// Now runs call, a small embedding request someone waits for, at once or not at all: like Do it goes
// only while model is loaded or loads without evicting anything and nothing loads or is waited for,
// but it takes no turn and keeps to no rate cap. ErrHeld means it can't go, or its server was busy.
func (b *Background) Now(ctx context.Context, model string, call func(context.Context) error) error {
	if b.cloud != nil && CloudModel(model) {
		return b.cloud.Now(ctx, model, call)
	}
	b.mu.Lock()
	backing := b.embeds.until.After(b.now())
	b.mu.Unlock()
	if backing {
		return ErrHeld
	}
	if b.load != nil {
		if wait, _ := b.check(ctx, Embedding, model); wait > 0 {
			return cmp.Or(ctx.Err(), ErrHeld)
		}
	}
	err := call(WithBackground(ctx))
	if ctx.Err() == nil && Busy(err) {
		return ErrHeld
	}
	return err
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
	return b.window.next(b.now())
}

// LastClose is when the window last closed, or the last midnight while it is always open.
func (b *Background) LastClose() time.Time {
	if b == nil {
		return Window{}.lastClose(time.Now())
	}
	return b.window.lastClose(b.now())
}

// InWindow reports whether a window is set and open.
func (b *Background) InWindow() bool {
	return b.window.Location != nil && b.window.From != b.window.To && b.window.open(b.now())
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

// open reports whether vision work may run now: inside the window, or once Studio has been unused
// for the idle time.
func (b *Background) open(now time.Time) bool {
	idle := time.Duration(b.idle.Load())
	return b.window.open(now) || idle > 0 && now.Sub(time.Unix(0, b.touched.Load())) >= idle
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
func (b *Background) wait(work Work) (time.Duration, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	wait := max(b.lane(work).until.Sub(now), b.last.Add(b.spacing).Sub(now), 0)
	if work == Vision && !b.open(now) {
		return max(wait, b.poll), "outside the window"
	}
	return wait, ""
}

// check asks the fleet whether work for model may go now, returning how long to wait if not and why.
func (b *Background) check(ctx context.Context, work Work, model string) (time.Duration, string) {
	fleet, err := b.load(ctx)
	b.mu.Lock()
	switch {
	case err != nil && ctx.Err() == nil && !b.blind:
		slog.Warn("Studio can't read Radiance's fleet; background AI work waits for it", "error", err)
		b.blind = true
	case err == nil && b.blind:
		slog.Info("Studio reads Radiance's fleet again")
		b.blind = false
	}
	embedder := b.embedder
	b.mu.Unlock()
	switch {
	case ctx.Err() != nil:
		return b.poll, ""
	case err != nil:
		return max(b.poll, b.spacing), "Radiance's fleet can't be read"
	}
	var target *FleetModel
	for i := range fleet.Models {
		m := &fleet.Models[i]
		if !m.Adapter && (m.ID == model || slices.Contains(m.Aliases, model)) {
			target = m
			break
		}
	}
	if target == nil {
		return b.poll, model + " is not in Radiance's fleet"
	}
	if target.State != "resident" && !b.parks(*target, work) && (work == Text || !fleet.room(*target, work)) {
		return b.poll, target.ID + " is " + target.State
	}
	if target.Waiting > 0 {
		return b.poll, fmt.Sprintf("%d requests wait for %s, %s", target.Waiting, target.ID, cmp.Or(target.WaitingFor, target.State))
	}
	if work == Vision && target.InFlight > 0 {
		return b.poll, target.ID + " is running"
	}
	for _, m := range fleet.Models {
		if m.Adapter || m.ID == target.ID || m.TextServer != target.TextServer {
			continue
		}
		switch {
		case m.State == "loading" || m.State == "waiting" || m.Waiting > 0 && m.State != "failed":
			why := m.ID + " is " + m.State
			if m.WaitingFor != "" {
				why += " for " + m.WaitingFor
			}
			return b.poll, why
		case work == Vision && m.InFlight > 0 && m.ID != embedder && !slices.Contains(m.Aliases, embedder):
			return b.poll, m.ID + " is running"
		}
	}
	return 0, ""
}

// parks reports whether work may load m though Radiance parks idle models for it: vision work inside
// a set window, once check finds nothing running or waited for. Studio being idle isn't enough.
func (b *Background) parks(m FleetModel, work Work) bool {
	return work == Vision && b.InWindow() && (m.State == "cold" || m.State == "parked")
}

// embeddingRoom is the free memory a card needs before background work loads an embedding model
// whose charge Radiance doesn't know yet, as it learns a model's charge when it first loads.
const embeddingRoom = 5 << 29 // 2.5 GiB

// room reports whether loading m would evict nothing: m is cold or parked, no model runs or waits,
// no two-card model is resident, and a card has room for it. Only embedding and vision models load
// this way, a vision model only once Radiance knows its charge; production parks or evicts them as
// usual when it needs the room.
func (f Fleet) room(m FleetModel, work Work) bool {
	if m.TextServer || work == Vision && m.Charge == 0 {
		return false
	}
	if m.State != "cold" && m.State != "parked" {
		return false
	}
	for _, other := range f.Models {
		if !other.Adapter && other.TextServer == m.TextServer && (other.InFlight > 0 || other.Waiting > 0 || other.State == "resident" && other.TP >= 2) {
			return false
		}
	}
	need := cmp.Or(m.Charge, embeddingRoom)
	return slices.ContainsFunc(f.Cards, func(c FleetCard) bool { return c.FreeBytes >= need })
}

func (b *Background) finish(lane *lane, err error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.last = b.now()
	server := "Radiance"
	if b.load == nil {
		server = "The cloud gateway"
		if !errors.Is(err, context.Canceled) {
			b.refusal = refusalReason(err)
		}
	}
	switch {
	case errors.Is(err, context.Canceled):
	case Busy(err):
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
