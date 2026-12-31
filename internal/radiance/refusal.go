package radiance

import (
	"context"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"
)

// ErrRefused is a reply a provider's content filter stopped.
var ErrRefused = errors.New("The text model's provider refused the request")

// What a refusal says: that the model can't do what a writer is asked, in the first person or none, or that its
// guidelines are against it.
const (
	cannot = `i(?: can(?:no|')t| can not| won'?t| will not|(?:'?m| am) (?:unable|not able) to)`
	doing  = `(?:assist|create|write|generate|comply|provide|fulfill?|do that)\b`
	flatly = `(?:cannot|can't|unable to) (?:assist|comply|fulfill?)\b|[^.!?\n]{0,120}\bagainst my (?:guidelines|policies)\b`
)

var (
	// refusalText is a whole reply that declines, however it goes on.
	refusalText = regexp.MustCompile(`(?i)^\W*(?:i(?:'?m| am) sorry|sorry, but|i apologi[sz]e|(?:unfortunately,? |as an ai\b[^.!?\n]{0,60}, )?` + cannot + ` (?:help|` + doing + `)|` + flatly + `)`)
	// refusalInside is a text within a reply's JSON that does. A prompt may open on a spoken line or say someone is
	// sorry, so an apology alone isn't one, nor are words in quotation marks.
	refusalInside = regexp.MustCompile(`(?i)^\s*(?:(?:i(?:'?m| am) sorry|sorry|i apologi[sz]e|unfortunately|as an ai)\b[^\n]{0,200}?\b(?:` + cannot + ` (?:help(?: with| you)|` + doing + `)|(?:this|that|your) request\b|my (?:guidelines|policies)\b)|` + cannot + ` (?:help(?: with| you)|` + doing + `)|` + flatly + `)`)
	refusalError  = regexp.MustCompile(`(?i)content|policy|safety|moderat|filter`)
)

// longestRefusal is the longest a text that only declines is.
const longestRefusal = 600

// Declined reports whether a chat call was refused for its content: its provider's filter stopped
// it, an error says why, or a short reply only declines, be it inside the JSON object it was asked for.
func Declined(reply string, err error) bool {
	if errors.Is(err, ErrRefused) {
		return true
	}
	if refused, ok := errors.AsType[*HTTPError](err); ok {
		return ContentError(refused.Status, refused.Message)
	}
	if err != nil {
		return false
	}
	reply = strings.TrimSpace(reply)
	if inside, ok := mainText(reply); ok {
		return len(inside) < longestRefusal && refusalInside.MatchString(straight(inside))
	}
	return len(reply) < longestRefusal && refusalText.MatchString(straight(reply))
}

// straight is text with its apostrophes typed one way.
func straight(text string) string { return strings.ReplaceAll(text, "\u2019", "'") }

// mainText is the longest text in a reply that is a JSON object, which is what it was asked for: a title or a note
// beside a prompt says nothing of whether that was written. ok is false for any other reply.
func mainText(reply string) (text string, ok bool) {
	if !strings.HasPrefix(reply, "{") && !strings.HasPrefix(reply, "```") {
		return "", false
	}
	var object map[string]any
	if ReplyJSON(reply, &object) != nil {
		return "", false
	}
	var read func(value any)
	read = func(value any) {
		switch value := value.(type) {
		case string:
			if value = strings.TrimSpace(value); len(value) > len(text) {
				text = value
			}
		case []any:
			for _, v := range value {
				read(v)
			}
		case map[string]any:
			for _, k := range slices.Sorted(maps.Keys(value)) {
				read(value[k])
			}
		}
	}
	read(object)
	return text, true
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
