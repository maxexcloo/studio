package radiance

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

// ErrRefused is a reply a provider's content filter stopped.
var ErrRefused = errors.New("The text model's provider refused the request")

var (
	refusalText  = regexp.MustCompile(`(?i)^\W*(?:i'?m sorry|sorry, but|i apologi[sz]e|i (?:can(?:no|')t|cannot|won'?t|am unable to|'m unable to|am not able to|'m not able to) (?:help|assist|create|write|generate|comply|provide|fulfil|fulfill|do that))`)
	refusalError = regexp.MustCompile(`(?i)content|policy|safety|moderat|filter`)
)

// Declined reports whether a chat call was refused for its content: its provider's filter stopped
// it, an error says why, or a short reply only declines.
func Declined(reply string, err error) bool {
	if errors.Is(err, ErrRefused) {
		return true
	}
	if refused, ok := errors.AsType[*HTTPError](err); ok {
		return ContentError(refused.Status, refused.Message)
	}
	reply = strings.TrimSpace(reply)
	return err == nil && len(reply) < 600 && refusalText.MatchString(reply)
}

// ContentError reports whether an error response refuses a request for its content.
func ContentError(status int, message string) bool {
	return (status == 400 || status == 403 || status == 451) && RefusesContent(message)
}

// RefusesContent reports whether a refusal's words say it was for the request's content.
func RefusesContent(message string) bool { return refusalError.MatchString(message) }

// WithUncensored lets chat calls made with ctx retry a refused request once on the uncensored
// version of a censored cloud model, for an account with Uncensored Models.
func WithUncensored(ctx context.Context, allowed bool) context.Context {
	return context.WithValue(ctx, uncensoredKey{}, allowed)
}

// MayUncensor reports whether WithUncensored allowed it on ctx.
func MayUncensor(ctx context.Context) bool {
	allowed, _ := ctx.Value(uncensoredKey{}).(bool)
	return allowed
}

type uncensoredKey struct{}
