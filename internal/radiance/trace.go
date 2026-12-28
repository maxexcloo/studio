package radiance

import (
	"context"
	"crypto/rand"
	"encoding/hex"
)

type traceKey struct{}

// WithTrace names the work done with ctx by a W3C trace ID, which every request it sends Radiance
// carries and Radiance logs as trace=, so the work can be followed through both logs. Work already
// named keeps its ID.
func WithTrace(ctx context.Context) context.Context {
	if Trace(ctx) != "" {
		return ctx
	}
	return context.WithValue(ctx, traceKey{}, randomHex(16))
}

// Trace is the trace ID WithTrace gave ctx, or "".
func Trace(ctx context.Context) string {
	id, _ := ctx.Value(traceKey{}).(string)
	return id
}

// traceparent is the W3C Trace Context header of one request made with ctx: its trace, or one of its
// own, and a new span.
func traceparent(ctx context.Context) string {
	return "00-" + Trace(WithTrace(ctx)) + "-" + randomHex(8) + "-01"
}

// randomHex is n random bytes in lower-case hex, never all zero, which the header doesn't allow.
func randomHex(n int) string {
	id := make([]byte, n)
	for {
		_, _ = rand.Read(id)
		for _, b := range id {
			if b != 0 {
				return hex.EncodeToString(id)
			}
		}
	}
}
