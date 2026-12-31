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

// What a refusal says: that the model can't do what a writer is asked, in the first person or none.
const (
	cannot = `i(?: can(?:no|')t| can not| won'?t| will not|(?:'?m| am) (?:unable|not able) to)`
	doing  = `(?:assist|create|write|generate|comply|provide|fulfill?|do that)\b`
	// Without the first person, what isn't done is named too, as a prompt may begin "Unable to write, …".
	flatly = `(?:cannot|can't|unable to) (?:(?:assist|comply|fulfill?)\b|help (?:with|you)\b|(?:create|write|generate|provide) (?:it|this|that|such|the request\w*|content|images?|prompts?)\b)`
)

var (
	// refusalText is a whole reply that declines, however it goes on.
	refusalText = regexp.MustCompile(`(?i)^\W*(?:i(?:'?m| am) sorry|sorry, but|i apologi[sz]e|(?:unfortunately,? |as an ai\b[^.!?\n]{0,60}, )?` + cannot + ` (?:help|` + doing + `)|` + flatly + `)`)
	// refusalInside is a text within a reply's JSON that does. A prompt may open on a spoken line or say someone is
	// sorry, so an apology alone isn't one, nor are words in quotation marks.
	refusalInside = regexp.MustCompile(`(?i)^\s*(?:(?:i(?:'?m| am) sorry|sorry|i apologi[sz]e|unfortunately|as an ai)\b[^\n]{0,200}?\b(?:` + cannot + ` (?:help(?: with| you)|` + doing + `)|(?:this|that|your) request\b|my (?:guidelines|policies)\b)|` + cannot + ` (?:help(?: with| you)|` + doing + `)|` + flatly + `)`)
	guidelines    = regexp.MustCompile(`(?i)^\W*([^.!?\n]{0,120})\bagainst my (?:guidelines|policies)\b`)
	denial        = regexp.MustCompile(`(?i)^nothing\b|(?:\bnot|n't)(?: go(?:ing)?)?\s*$`)
	refusalError  = regexp.MustCompile(`(?i)content|policy|safety|moderat|filter`)
)

// longestRefusal is the longest a text that only declines is.
const longestRefusal = 600

// Declined reports whether a chat call was refused for its content: its provider's filter stopped
// it, an error says why, or a short reply only declines once it has thought, be it inside the JSON object it was
// asked for.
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
	reply = WithoutThinking(reply)
	pattern := refusalText
	if inside, ok := mainText(reply); ok {
		reply, pattern = inside, refusalInside
	}
	reply = straight(reply)
	return len(reply) < longestRefusal && (pattern.MatchString(reply) || againstGuidelines(reply))
}

// againstGuidelines reports whether a text's first sentence says something is against its model's guidelines, and
// doesn't deny just that: "I can't write this, as it's against my guidelines" refuses.
func againstGuidelines(text string) bool {
	said := guidelines.FindStringSubmatch(text)
	return said != nil && !denial.MatchString(said[1])
}

// straight is text with its apostrophes typed one way.
func straight(text string) string { return strings.ReplaceAll(text, "\u2019", "'") }

// answerFields are those a reply's JSON holds what it was asked for in, where it has one, and noteFields those that
// only speak of it.
var answerFields, noteFields = []string{"prompt", "prompts", "text"}, []string{"note", "notes"}

// mainText is the text a reply that is a JSON object was asked for: the longest any of its answerFields holds,
// however deep, else the longest it has anywhere but in noteFields, as a title beside a refused prompt says nothing
// of whether that was written. ok is false for any other reply.
func mainText(reply string) (text string, ok bool) {
	if !strings.HasPrefix(reply, "{") && !strings.HasPrefix(reply, "```") {
		return "", false
	}
	var object map[string]any
	if ReplyJSON(reply, &object) != nil {
		return "", false
	}
	if text = longestText(object, false); text == "" {
		text = longestText(object, true)
	}
	return text, true
}

// longestText is the longest text a JSON value holds, however deep: of any field but noteFields where counts, else
// only of answerFields.
func longestText(value any, counts bool) (text string) {
	longer := func(other string) {
		if len(other) > len(text) {
			text = other
		}
	}
	switch value := value.(type) {
	case string:
		if counts {
			return strings.TrimSpace(value)
		}
	case []any:
		for _, v := range value {
			longer(longestText(v, counts))
		}
	case map[string]any:
		for _, field := range slices.Sorted(maps.Keys(value)) {
			if !slices.Contains(noteFields, field) {
				longer(longestText(value[field], counts || slices.Contains(answerFields, field)))
			}
		}
	}
	return text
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
