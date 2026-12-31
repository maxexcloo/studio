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
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
)

// Busy reports whether err means Radiance or the cloud gateway is busy (429, 503), did not answer,
// gave the model's memory to another or can't serve the model at all, so the request should wait
// rather than count against what it was for.
func Busy(err error) bool {
	if response, ok := errors.AsType[*HTTPError](err); ok {
		return response.Status == 429 || response.Status == 503 || response.Withheld
	}
	_, transport := errors.AsType[*url.Error](err)
	return transport || MadeWay(err) || errors.Is(err, errSilent) || errors.Is(err, context.DeadlineExceeded)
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

// Open reports whether the window is open at now.
func (w Window) Open(now time.Time) bool {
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

// Next is when the window next opens, or zero while it is open or unset.
func (w Window) Next(now time.Time) time.Time {
	if w.Open(now) {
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
// vision model may load, and only while that evicts nothing, except that an embedding model may take the
// room of idle ones while the GPUs have nothing to do (spared), and inside a set window vision work may
// have Radiance park idle models for it. Inside a task's hours it also takes turns with
// Dream (takeTurn), which otherwise keeps the fleet busy without end. It waits while the fleet can't
// be read. Work for a cloud model goes through cloud instead, which has its own turns, rate cap and
// backoff and no fleet to wait for.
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

	// Between holds Dream's next run and waits out its current one, until release
	// (queue.BetweenDream); nil never does.
	Between func(ctx context.Context) (release func(), ok bool)
	// Idle reports whether nothing of Studio's runs on the GPUs or waits for them (queue.Idle), and Refresh has the
	// next reading of the fleet made afresh (Client.InvalidateFleet): without both, idle models are never asked to
	// make room.
	Idle    func(ctx context.Context) bool
	Refresh func()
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

// Task is a part of Upkeep with hours of its own.
type Task string

const (
	Embeddings   Task = "embeddings"
	DreamReviews Task = "dream-reviews"
	Captions     Task = "captions"
)

// order is how tasks share a turn: embeddings take seconds, and a review of a Dream image writes
// its caption too, so captions come last and never describe one twice.
var order = []Task{Embeddings, DreamReviews, Captions}

// taskOf is the task a request belongs to, "" for one with no hours, as text has.
func taskOf(ctx context.Context, work Work) Task {
	if work == Embedding {
		return Embeddings
	}
	switch Job(ctx) {
	case "caption":
		return Captions
	case "quality":
		return DreamReviews
	}
	return ""
}

type waiter struct {
	task   Task
	vision bool
	// stuck is set while the model can't run at all, so nothing waits behind it.
	stuck bool
}

// Dream has the fleet for turnEvery after a turn that left nothing waiting, and for retryEvery after
// one Radiance kept from finishing.
const (
	turnEvery  = 15 * time.Minute
	retryEvery = 5 * time.Minute
)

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
	err := call(WithBackground(ctx))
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

// behind is how long w waits for a task before its own in order: one with a request waiting, or that
// just ended one and may ask for the next. Embeddings go first only during a turn or while one is
// asked for, as outside one they may wait for room a loaded vision model doesn't need.
func (b *Background) behind(w *waiter) (time.Duration, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	place := slices.Index(order, w.task)
	if place < 0 {
		return 0, ""
	}
	now := b.now()
	for other := range b.waiting {
		if i := slices.Index(order, other.task); i >= 0 && i < place && !other.stuck &&
			(other.task == Embeddings && (b.release != nil || b.asking) || other.vision && b.open(now, other.task)) {
			return b.poll, string(other.task) + " go first"
		}
	}
	if settled := b.last.Add(b.poll / 15); b.release != nil && now.Before(settled) && slices.Index(order, b.ranTask) < place {
		return settled.Sub(now), string(b.ranTask) + " go first"
	}
	return 0, ""
}

// takeTurn holds Dream for task's work inside its hours, reporting whether it now does. The turn
// serves every task whose hours are open and ends once nothing has used it for poll.
func (b *Background) takeTurn(ctx context.Context, task Task) bool {
	b.mu.Lock()
	if b.Between == nil || task == "" || b.asking || b.release != nil || !b.due(task) || b.now().Before(b.nextTurn) {
		b.mu.Unlock()
		return false
	}
	b.asking = true
	b.mu.Unlock()
	release, ok := b.Between(ctx)
	b.mu.Lock()
	b.asking = false
	if ok {
		b.release = release
		b.lapseLocked()
	} else {
		b.nextTurn = b.now().Add(b.poll)
	}
	b.mu.Unlock()
	if ok {
		slog.Info("Upkeep takes a turn before Dream", "task", task)
		b.Wake()
	}
	return ok
}

// lapseLocked starts the wait for the next use of a turn, or of catching up, afresh; b.mu is held.
func (b *Background) lapseLocked() {
	if b.lapse != nil {
		b.lapse.Stop()
	}
	b.lapse = time.AfterFunc(b.poll, b.endTurn)
}

// endTurn gives Dream the fleet back, unless a request is under way.
func (b *Background) endTurn() {
	b.mu.Lock()
	if len(b.running) > 0 || b.asking {
		b.lapseLocked()
		b.mu.Unlock()
		return
	}
	left := false
	for w := range b.waiting {
		left = left || w.task != "" && b.due(w.task)
	}
	if !left {
		b.catching = false
	}
	release := b.release
	if b.release = nil; release != nil {
		b.nextTurn = b.now().Add(turnEvery)
		if left {
			b.nextTurn = b.now().Add(retryEvery)
		}
	}
	b.mu.Unlock()
	if release != nil {
		slog.Info("Upkeep's turn ends", "left", left)
		release()
	}
}

// CatchUp opens every task's hours now, until nothing waits.
func (b *Background) CatchUp() {
	b.mu.Lock()
	b.catching, b.nextTurn = true, time.Time{}
	b.lapseLocked()
	b.mu.Unlock()
	b.Wake()
}

// CloudRefusal is why the cloud gateway refused its last background request, in words for an
// administrator; "" once it answers one.
func (b *Background) CloudRefusal() string {
	b.cloud.mu.Lock()
	defer b.cloud.mu.Unlock()
	return b.cloud.refusal
}

// SetHours gives task a window of its own.
func (b *Background) SetHours(task Task, window Window) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.hours == nil {
		b.hours = map[Task]Window{}
	}
	b.hours[task] = window
}

// hoursOf is the window task keeps; b.mu is held.
func (b *Background) hoursOf(task Task) Window {
	if window, ok := b.hours[task]; ok {
		return window
	}
	return b.window
}

// due reports whether task's hours are open now, when its work goes before Dream's; b.mu is held.
func (b *Background) due(task Task) bool {
	return b.catching || b.hoursOf(task).Open(b.now())
}

// Due reports whether task's hours are open now, when its work goes before Dream's.
func (b *Background) Due(task Task) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.due(task)
}

// TaskState is what a task is doing now.
type TaskState struct {
	// Running is whether Radiance has one of its requests, Asking whether its turn waits out Dream's
	// run, and Stuck whether its model can't run at all.
	Running, Asking, Stuck bool
	// Next is when its hours next open, zero while they are open.
	Next time.Time
}

// State is what task is doing now on model. A cloud model needs no hours for embeddings.
func (b *Background) State(task Task, model string) TaskState {
	if b.cloud != nil && modelnames.IsCloud(model) {
		state := b.cloud.State(task, "")
		if task != Embeddings {
			state.Next = b.State(task, "").Next
		}
		return state
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	state := TaskState{Running: b.running[task]}
	if !b.due(task) {
		state.Next = b.hoursOf(task).Next(b.now())
	}
	for w := range b.waiting {
		if w.task == task {
			state.Asking, state.Stuck = b.asking && b.due(task), w.stuck
		}
	}
	return state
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

// check asks the fleet whether work for model may go now, returning how long to wait if not and why,
// and whether that is because the model can't run at all.
func (b *Background) check(ctx context.Context, work Work, model string) (wait time.Duration, why string, stuck bool) {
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
		return b.poll, "", false
	case err != nil:
		return max(b.poll, b.spacing), "Radiance's fleet can't be read", true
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
		return b.poll, model + " is not in Radiance's fleet", true
	}
	if target.State != "resident" && !b.parks(ctx, *target, work) && (work == Text || !fleet.room(*target, work)) && !b.spared(ctx, fleet, *target, work) {
		return b.poll, target.ID + " is " + target.State, target.State == "failed"
	}
	if target.Waiting > 0 {
		return b.poll, fmt.Sprintf("%d requests wait for %s, %s", target.Waiting, target.ID, cmp.Or(target.WaitingFor, target.State)), false
	}
	if work == Vision && target.InFlight > 0 {
		return b.poll, target.ID + " is running", false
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
			return b.poll, why, false
		case work == Vision && m.InFlight > 0 && m.ID != embedder && !slices.Contains(m.Aliases, embedder):
			return b.poll, m.ID + " is running", false
		}
	}
	return 0, "", false
}

// parks reports whether work may load m though Radiance parks idle models for it: any task's during a
// turn, and vision work inside set hours, once check finds nothing running or waited for. Studio
// being idle isn't enough.
func (b *Background) parks(ctx context.Context, m FleetModel, work Work) bool {
	if work == Text || m.State != "cold" && m.State != "parked" {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	hours := b.hoursOf(taskOf(ctx, work))
	return b.release != nil || work == Vision && (b.catching || hours.Location != nil && hours.From != hours.To && hours.Open(b.now()))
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

// spareRoom is what a card keeps free past the embedding model's charge where idle models make its room, for what
// engines allocate on first use.
const spareRoom = 512 << 20

// spares reports whether models that are only kept open would make room for m, of which Radiance takes no more than
// it lacks. That is only while no model at all is at work or on its way in or out: how much more a clip under way
// will need nobody says, and one it runs out of memory or slows costs far more than an embedding is worth. Pinned
// models and those of a higher priority don't give way, and a parked model returns to the cards it was on.
func (f Fleet) spares(m FleetModel) bool {
	if m.TextServer || m.Charge == 0 || m.State != "cold" && m.State != "parked" {
		return false
	}
	held := map[int]int64{}
	for _, o := range f.Models {
		if o.Adapter || o.ID == m.ID || o.TextServer {
			continue
		}
		settled := o.State == "resident" || o.State == "cold" || o.State == "parked" || o.State == "failed"
		if !settled || o.InFlight > 0 || o.Waiting > 0 || o.Doing != "" {
			return false
		}
		if o.State == "resident" && !o.Pinned && o.Priority <= m.Priority {
			for _, c := range f.Cards {
				held[c.Card] += o.VRAMByCard[strconv.Itoa(c.Card)]
			}
		}
	}
	room := 0
	for _, c := range f.Cards {
		returns := m.State != "parked" || len(m.Cards) == 0 || slices.Contains(m.Cards, c.Card)
		if returns && c.FreeBytes+held[c.Card] >= m.Charge+spareRoom {
			room++
		}
	}
	return room >= max(m.TP, 1)
}

// spared is spares for an embedding model while nothing waits for the GPUs either, as a clip would start in the
// moment between two, and on a reading of the fleet made now, as the last may be from before one began.
func (b *Background) spared(ctx context.Context, fleet Fleet, m FleetModel, work Work) bool {
	if work != Embedding || b.Idle == nil || b.Refresh == nil || !fleet.spares(m) || !b.Idle(ctx) {
		return false
	}
	b.Refresh()
	fleet, err := b.load(ctx)
	if err != nil {
		return false
	}
	i := slices.IndexFunc(fleet.Models, func(o FleetModel) bool { return !o.Adapter && o.ID == m.ID })
	return i >= 0 && fleet.spares(fleet.Models[i])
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
