package queue

import (
	"context"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestRefusalsRadianceSaysMayPassAreSentAgain(t *testing.T) {
	t.Parallel()
	refusal := &radiance.HTTPError{Status: 500, Code: "unsupported", Message: "model 'h3' could not be loaded"}
	for _, c := range []struct {
		err      error
		refusals int
		want     bool
		delay    time.Duration
	}{
		{&radiance.HTTPError{Status: 503}, 0, true, 5 * time.Second},
		{&radiance.HTTPError{Status: 429, Code: "server_overloaded", RetryAfter: 7 * time.Second}, 0, true, 7 * time.Second},
		{&radiance.HTTPError{Status: 503, Code: "load_timeout", RetryAfter: 3 * time.Second}, 0, true, 3 * time.Second},
		{&radiance.HTTPError{Status: 503, Code: "insufficient_memory", RetryAfter: 9 * time.Second}, 1, true, 2 * refusalDelay},
		{HeldError{Why: "Not enough memory right now", Failed: true}, 0, true, refusalDelay},
		{HeldError{Why: radiance.LoadRefusal, Failed: true}, 0, true, refusalDelay},
		{HeldError{Why: "The model failed to load", Failed: true}, 0, false, 0},
		{&radiance.HTTPError{Status: 503, Code: "load_failed", RetryAfter: time.Second}, 0, true, time.Second},
		{refusal, 0, true, refusalDelay},
		{refusal, 2, true, 4 * refusalDelay},
		{refusal, refusalTries, false, 0},
		{&radiance.HTTPError{Status: 500, Code: "unsupported", Message: "fixture cannot run here"}, 0, false, 0},
		{&radiance.HTTPError{Status: 500, Code: "weights_unavailable", Message: "model 'h3' could not be loaded"}, 0, false, 0},
		{&radiance.HTTPError{Status: 400, Message: "size: must be one of 1024x1024"}, 0, false, 0},
		{&radiance.HTTPError{Status: 501, Message: "mask: not supported by this model"}, 0, false, 0},
	} {
		delay, again := resend(c.err, c.refusals)
		if again != c.want || again && delay != c.delay {
			t.Errorf("%v after %d refusals: again %v in %v, want %v in %v", c.err, c.refusals, again, delay, c.want, c.delay)
		}
	}
}

func TestALoadThatFoundNoMemoryCountsAgainstItsModel(t *testing.T) {
	t.Parallel()
	for err, want := range map[error]bool{
		&radiance.HTTPError{Status: 503, Code: "insufficient_memory"}: true,
		HeldError{Why: WaitingForMemory}:                              true,
		context.Canceled:                                              false,
		&radiance.HTTPError{Status: 400, Message: "bad size"}:         false,
	} {
		if got := breaks(err); got != want {
			t.Errorf("%v counts against its model: %v, want %v", err, got, want)
		}
	}
}
