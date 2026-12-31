package radiance

import "context"

type backgroundKey struct{}

// WithBackground marks a call's work as background, below what people wait for.
func WithBackground(ctx context.Context) context.Context {
	return context.WithValue(ctx, backgroundKey{}, true)
}

// InBackground reports whether ctx is background work (WithBackground) that nobody waits on.
func InBackground(ctx context.Context) bool { return ctx.Value(backgroundKey{}) != nil }

// Priority is a request's place in Radiance's queue: background work below what people wait for.
func Priority(ctx context.Context) int {
	if ctx.Value(backgroundKey{}) != nil {
		return -1
	}
	return 0
}
