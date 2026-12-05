package radiance

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net/url"
	"sync"
	"time"
)

// Busy reports whether err means Radiance is busy (429, 503) or did not answer, so the request
// should wait for Radiance rather than count against what it was for.
func Busy(err error) bool {
	var response *HTTPError
	if errors.As(err, &response) {
		return response.Status == 429 || response.Status == 503
	}
	var transport *url.Error
	return errors.As(err, &transport) || errors.Is(err, errSilent) || errors.Is(err, context.DeadlineExceeded)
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
	var response *HTTPError
	if errors.As(err, &response) {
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

// Work is the kind of background request: an embedding is cheap, a vision reply is not.
type Work int

const (
	Embedding Work = iota
	Vision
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

// Background paces Studio's background AI work so it yields to people on a shared Radiance: one
// request at a time, only while the fleet has nothing waiting (vision also only while nothing
// runs, and inside the window), at most the rate cap, and backing off while Radiance is busy.
// When the fleet can't be read, it keeps to a quarter of the rate cap instead.
type Background struct {
	load    func(context.Context) (Load, error)
	window  Window
	spacing time.Duration
	backoff Backoff
	// poll is the longest wait before looking again: at a busy fleet, or for the window to open.
	poll time.Duration
	now  func() time.Time
	turn chan struct{}

	mu    sync.Mutex
	last  time.Time
	until time.Time
	blind bool
}

func NewBackground(load func(context.Context) (Load, error), window Window, perMinute int) *Background {
	return &Background{
		load: load, window: window, spacing: time.Minute / time.Duration(perMinute),
		backoff: Backoff{Min: 20 * time.Second, Max: 5 * time.Minute, jitter: rand.Float64},
		poll:    30 * time.Second, now: time.Now, turn: make(chan struct{}, 1),
	}
}

// Do runs call, one Radiance request of background work, once it may go. It returns call's error,
// or ctx's while waiting.
func (b *Background) Do(ctx context.Context, work Work, call func(context.Context) error) error {
	for {
		select {
		case b.turn <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		wait := b.wait(work)
		if wait == 0 {
			wait = b.check(ctx, work)
		}
		if wait == 0 {
			break
		}
		<-b.turn
		timer := time.NewTimer(min(wait, b.poll))
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	defer func() { <-b.turn }()
	err := call(ctx)
	b.finish(err)
	return err
}

// wait is how long work has to wait before it may ask the fleet.
func (b *Background) wait(work Work) time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	spacing := b.spacing
	if b.blind {
		spacing *= 4
	}
	wait := max(b.until.Sub(now), b.last.Add(spacing).Sub(now), 0)
	if work == Vision && !b.window.open(now) {
		wait = max(wait, b.poll)
	}
	return wait
}

// check asks the fleet whether work may go now, returning how long to wait if not.
func (b *Background) check(ctx context.Context, work Work) time.Duration {
	load, err := b.load(ctx)
	b.mu.Lock()
	switch {
	case err != nil && ctx.Err() == nil && !b.blind:
		slog.Warn("Studio can't read Radiance's fleet; background AI work slows down", "error", err)
		b.blind = true
	case err == nil && b.blind:
		slog.Info("Studio reads Radiance's fleet again")
		b.blind = false
	}
	b.mu.Unlock()
	switch {
	case ctx.Err() != nil:
		return b.poll
	case err != nil:
		return b.wait(work)
	case load.Waiting > 0 || work == Vision && load.InFlight > 0:
		return b.poll
	}
	return 0
}

func (b *Background) finish(err error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.last = b.now()
	switch {
	case errors.Is(err, context.Canceled):
	case Busy(err):
		starting := b.backoff.step == 0
		delay := b.backoff.Fail(err)
		b.until = b.last.Add(delay)
		if starting {
			slog.Warn("Radiance is busy; background AI work backs off", "error", err, "retry", delay)
		}
	default:
		if b.backoff.Reset() {
			slog.Info("Radiance has room again; background AI work resumes")
		}
	}
}
