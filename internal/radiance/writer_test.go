package radiance

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestWriteTakesOnlyTheCheckedAnswer(t *testing.T) {
	var model Model
	model.Capabilities.Reasoning, model.Capabilities.Grammar = true, true
	replies := []string{"I need craft prompt only. Should plan first: a keeper, a lamp, a storm.", `Plan done. {"prompt": "A keeper lights a lamp in a storm."}`}
	var asked []string
	ask := func(ctx context.Context, messages []ChatMessage) (string, error) {
		ctx = Fit(ctx, model)
		if ReasoningEffort(ctx) != "none" || ReplyFormat(ctx) == nil {
			t.Errorf("a writer's model that reasons and offers JSON should answer without reasoning, in JSON")
		}
		asked = append(asked, messages[len(messages)-1].Content)
		return replies[len(asked)-1], nil
	}
	written, err := Write(t.Context(), []ChatMessage{{Role: "user", Content: "Write."}}, ask, func(w *struct{ Prompt string }) string {
		if w.Prompt == "" {
			return "Your reply had no prompt."
		}
		return ""
	})
	if err != nil || written.Prompt != "A keeper lights a lamp in a storm." || len(asked) != 2 || !strings.Contains(asked[1], "no JSON object") {
		t.Fatalf("a reply leading with planning should be asked again and only its prompt kept: %q %v %q", written.Prompt, err, asked)
	}

	_, err = Write(t.Context(), nil, func(context.Context, []ChatMessage) (string, error) { return replies[0], nil },
		func(*struct{ Prompt string }) string { return "" })
	if !errors.Is(err, ErrUnusable) {
		t.Fatalf("two replies without an answer should be unusable: %v", err)
	}
	if ctx := Fit(t.Context(), model); ReasoningEffort(ctx) != "" || ReplyFormat(ctx) != nil {
		t.Fatal("only a writer's calls should be fitted")
	}
}
