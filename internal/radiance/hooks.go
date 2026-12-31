package radiance

import "context"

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

func Begun(ctx context.Context) {
	if f, _ := ctx.Value(begunKey{}).(func()); f != nil {
		f()
	}
}

// WithLoading has chat calls made with ctx call loading, once per call, with the model Radiance
// reports it is loading for them.
func WithLoading(ctx context.Context, loading func(model string)) context.Context {
	return context.WithValue(ctx, loadingKey{}, loading)
}

// Loading returns the hook WithLoading set on ctx, or nil.
func Loading(ctx context.Context) func(model string) {
	loading, _ := ctx.Value(loadingKey{}).(func(string))
	return loading
}

type loadingKey struct{}

// WithThinking has chat calls made with ctx pass the reasoning a model streams before its reply to
// thinking, piece by piece.
func WithThinking(ctx context.Context, thinking func(text string)) context.Context {
	return context.WithValue(ctx, thinkingKey{}, thinking)
}

type thinkingKey struct{}

// WithCalling has chat calls made with ctx pass each tool call to calling as its arguments stream,
// so far as they have come.
func WithCalling(ctx context.Context, calling func(ChatCall)) context.Context {
	return context.WithValue(ctx, callingKey{}, calling)
}

type callingKey struct{}
