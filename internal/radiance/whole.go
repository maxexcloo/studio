package radiance

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"
)

// ErrCutShort is a reply nobody watched that ended before it was finished (Unfinished), asked for with twice the
// room too (Whole). Its caller has nothing to use, as with any ErrUnusable.
var ErrCutShort = fmt.Errorf("%w: it was cut short", ErrUnusable)

// unfinished are the reasons a reply ends for before its model was done, but for a stream that only broke off.
var unfinished = []string{"length", "model_context_window_exceeded", "network_error", "insufficient_system_resource", "aborted"}

// Unfinished reports whether a reply that ended for reason is only part of one. A whole JSON object is all that was
// asked for, whatever its model would have gone on to say.
func Unfinished(reason, reply string) bool {
	reply = WithoutThinking(reply)
	return slices.Contains(unfinished, reason) && !(strings.HasPrefix(reply, "{") && json.Valid([]byte(reply)))
}

// cutShort is err, or ErrCutShort where a reply nobody watched came only in part.
func cutShort(reply ChatMessage, err error) error {
	if reply.CutShort && (err == nil || errors.Is(err, ErrEnded)) {
		return ErrCutShort
	}
	return err
}

type roomKey struct{}

// Whole has ask bring a whole reply, once more with twice the room where it was cut short. Whoever watches a reply
// come has read it as far as it goes, so theirs is not asked for so. Nor is one its caller hasn't the time for, as
// twice the reply may take twice as long, and running out of time counts against the model (Assistant.Rest).
func Whole[T any](ctx context.Context, model string, ask func(context.Context) (T, error)) (T, error) {
	start := time.Now()
	reply, err := ask(ctx)
	if !errors.Is(err, ErrCutShort) || ctx.Err() != nil || ctx.Value(roomKey{}) != nil {
		return reply, err
	}
	if deadline, set := ctx.Deadline(); set && time.Until(deadline) < 2*time.Since(start) {
		return reply, err
	}
	slog.Info("A text model's reply was cut short; it is asked for again with more room", "job", Job(ctx), "trace", Trace(ctx), "model", model)
	return ask(context.WithValue(ctx, roomKey{}, true))
}

// usualRoom caps the reply of a job without a cap of its own, beside what its thinking takes.
const usualRoom = 4096

// Room is a reply's cap, twice itself as Whole asks again. One that had none, 0, was cut at its provider's own, so
// it is then asked for with twice the usual; one left uncapped on purpose stays so.
func Room(ctx context.Context, tokens int) int {
	if ctx.Value(roomKey{}) == nil || tokens < 0 {
		return tokens
	}
	return 2 * cmp.Or(tokens, usualRoom+thinkingRoom[ReasoningEffort(ctx)])
}
