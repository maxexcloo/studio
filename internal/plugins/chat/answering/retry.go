package answering

import (
	"context"
	"errors"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

var ErrStopped = errors.New("stopped by the user")

// TooLong matches a refusal of a prompt beyond the model's context, as Radiance and cloud gateways word it.
var TooLong = regexp.MustCompile(`(?i)context|too long|shorter prompt`)

// OverLong reports whether a model refused a prompt as beyond its context.
func OverLong(err *radiance.HTTPError) bool {
	return (err.Status == http.StatusBadRequest || err.Status == http.StatusRequestEntityTooLarge) && TooLong.MatchString(err.Message)
}

// RetryDelays are the pauses before retrying a transient Chat reply failure before any text has
// streamed (up to three tries), respecting Retry-After up to maxRetryDelay.
var RetryDelays = []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second}

const maxRetryDelay = 30 * time.Second

func RetryDelay(attempt int, retryAfter time.Duration) time.Duration {
	var base time.Duration
	if attempt >= 0 && attempt < len(RetryDelays) {
		base = RetryDelays[attempt]
	}
	if retryAfter > 0 {
		return min(max(base, retryAfter), maxRetryDelay)
	}
	return base
}

// Transient reports whether err is a transient gateway, server or network blip worth
// retrying automatically: HTTP 429/500/502/503/504, network/EOF drops, early stream endings, a model
// that made way for another and per-request timeouts; never user cancellation, billing/quota limits,
// permanent load failures, 400/401/403/404 or content/moderation refusals.
func Transient(ctx context.Context, err error) (time.Duration, bool) {
	if err == nil || ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, ErrStopped) {
		return 0, false
	}
	if _, held := errors.AsType[fleet.HeldError](err); held {
		return 0, false
	}
	if radiance.MadeWay(err) {
		return 0, true
	}
	if e, ok := errors.AsType[*radiance.HTTPError](err); ok {
		if e.Withheld || radiance.IsBillingError(e.Status, e.Message, e.Code) ||
			(e.Upstream == "" && radiance.LoadFailure(e.Code) != "") ||
			radiance.ContentError(e.Status, e.Message) {
			return 0, false
		}
		if e.Status == http.StatusTooManyRequests || e.Status == http.StatusInternalServerError ||
			e.Status == http.StatusBadGateway || e.Status == http.StatusServiceUnavailable ||
			e.Status == http.StatusGatewayTimeout {
			return e.RetryAfter, true
		}
		return 0, false
	}
	if e, ok := errors.AsType[*remote.Error](err); ok {
		if radiance.IsBillingError(e.Status, e.Message, e.Detail) || radiance.ContentError(e.Status, e.Message) {
			return 0, false
		}
		if e.Status == http.StatusTooManyRequests || e.Status == http.StatusInternalServerError ||
			e.Status == http.StatusBadGateway || e.Status == http.StatusServiceUnavailable ||
			e.Status == http.StatusGatewayTimeout {
			return e.RetryAfter, true
		}
		return 0, false
	}
	if e, ok := errors.AsType[*radiance.StreamError](err); ok {
		if e.Upstream == "" || radiance.IsBillingError(0, e.Message, e.Code) ||
			radiance.ContentError(0, e.Message) || TooLong.MatchString(e.Message) {
			return 0, false
		}
		return 0, true
	}
	if errors.Is(err, radiance.ErrEnded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
		radiance.Lost(err) || errors.Is(err, context.DeadlineExceeded) {
		return 0, true
	}
	return 0, false
}

func Sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return context.Cause(ctx)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-timer.C:
		return nil
	}
}
