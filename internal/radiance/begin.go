package radiance

import (
	"context"
	"fmt"
	"time"
)

// LocalWait is how long a Radiance text model may take to begin a reply the cloud could write
// instead: room for a loaded model with a request or two ahead, not for a load.
var LocalWait = 15 * time.Second

// LoadLimit is how long someone waits for a Radiance text model to begin a reply nothing else can
// write: twice its load timeout, as it may wait for room before it loads. It ends a load that never
// does, which Radiance's keepalives keep from looking silent.
const LoadLimit = 2 * loadWait

var (
	errSlow = fmt.Errorf("the text model didn't begin its reply in time: %w", context.DeadlineExceeded)
	errCold = fmt.Errorf("the text model isn't loaded: %w", context.DeadlineExceeded)
)

type askedKey struct{}

// WithAsked has chat calls made with ctx call asked with the model as each is sent to Radiance, which
// says it is loading the model only a keepalive (10 seconds) later.
func WithAsked(ctx context.Context, asked func(model string)) context.Context {
	return context.WithValue(ctx, askedKey{}, asked)
}

func asked(ctx context.Context, model string) {
	if f, _ := ctx.Value(askedKey{}).(func(string)); f != nil {
		f(model)
	}
}

type begunKey struct{}

// WithBegun has chat calls made with ctx call begun as each reply's first words, reasoning or tool
// call come.
func WithBegun(ctx context.Context, begun func()) context.Context {
	return context.WithValue(ctx, begunKey{}, begun)
}

func begun(ctx context.Context) {
	if f, _ := ctx.Value(begunKey{}).(func()); f != nil {
		f()
	}
}

// Begin makes a chat call to m, given up on where its reply doesn't begin within limit, 0 for no
// limit, or, with leave, where Radiance has to load m: before asking where m's card says so (Closed),
// as Radiance finishes a load it was asked for though nobody waits, else as soon as Radiance does.
// Giving up is a context.DeadlineExceeded, so it counts as busy (Busy) or out, while ctx itself goes on.
func Begin[T any](ctx context.Context, m Model, limit time.Duration, leave bool, call func(context.Context) (T, error)) (T, error) {
	if leave && m.Closed() {
		var none T
		return none, errCold
	}
	bound, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	stop, again := func() {}, func() {}
	if limit > 0 {
		timer := time.AfterFunc(limit, func() { cancel(errSlow) })
		stop, again = func() { timer.Stop() }, func() { timer.Reset(limit) }
		defer stop()
	}
	outer := Loading(ctx)
	asked := WithLoading(bound, func(model string) {
		if leave {
			cancel(errCold)
			return
		}
		again()
		if outer != nil {
			outer(model)
		}
	})
	asked = WithBegun(asked, func() { stop(); begun(ctx) })
	reply, err := call(asked)
	if cause := context.Cause(bound); err != nil && ctx.Err() == nil && (cause == errSlow || cause == errCold) {
		err = cause
	}
	return reply, err
}
