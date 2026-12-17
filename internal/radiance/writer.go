package radiance

import (
	"context"
	"errors"
	"slices"
)

// ErrUnusable is a writer's reply that failed its check twice.
var ErrUnusable = errors.New("The chat model returned an unusable reply")

type writingKey struct{}

type formatKey struct{}

// Write asks a writer for an answer in a JSON object, read into T, and returns it once check
// passes it. ask sends messages to a chat model of its choice with the ctx it is given, which it
// fits to that model (Fit). check may tidy the answer, and returns why it is unusable or "". An
// unusable reply is asked again once, told why; a second one is ErrUnusable.
func Write[T any](ctx context.Context, messages []ChatMessage, ask func(context.Context, []ChatMessage) (string, error), check func(*T) string) (T, error) {
	ctx = context.WithValue(ctx, writingKey{}, true)
	messages = slices.Clone(messages)
	var answer T
	for attempt := range 2 {
		reply, err := ask(ctx, messages)
		if err != nil {
			return answer, err
		}
		answer = *new(T)
		problem := "Your reply held no JSON object."
		if ReplyJSON(reply, &answer) == nil {
			problem = check(&answer)
		}
		if problem == "" {
			return answer, nil
		}
		if attempt == 1 {
			return answer, ErrUnusable
		}
		messages = append(messages, ChatMessage{Role: "assistant", Content: reply},
			ChatMessage{Role: "user", Content: problem + " Reply again with only the JSON object asked for."})
	}
	return answer, nil
}

// Fit readies a writer's ctx (Write) for model m: m answers without reasoning first where its card
// or gateway entry has a reasoning setting, and in a JSON object where it offers that
// (ReplyFormat). Other calls' ctx is returned as it is.
func Fit(ctx context.Context, m Model) context.Context {
	if ctx.Value(writingKey{}) == nil {
		return ctx
	}
	if m.Capabilities.Reasoning {
		ctx = WithReasoningEffort(ctx, "none")
	}
	if m.Capabilities.Grammar {
		ctx = context.WithValue(ctx, formatKey{}, true)
	}
	return ctx
}

// FitTo is Fit for the model id names among models, or ctx as it is when none does.
func FitTo(ctx context.Context, models []Model, id string) context.Context {
	if i := slices.IndexFunc(models, func(m Model) bool { return m.ID == id }); i >= 0 {
		return Fit(ctx, models[i])
	}
	return ctx
}

// ReplyFormat is the response_format of chat calls made with ctx: a JSON object where Fit found
// the model offers one, else nil.
func ReplyFormat(ctx context.Context) any {
	if ctx.Value(formatKey{}) == nil {
		return nil
	}
	return map[string]string{"type": "json_object"}
}
