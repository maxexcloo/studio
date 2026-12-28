package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// writings are who wrote the prompts of one of a chat's calls: the steps that led to each, by its
// words, which its jobs keep, and the models that answered.
type writings struct {
	// model is the text model whose reply made the call.
	model   string
	writers *radiance.Writers
	mu      sync.Mutex
	steps   map[string]store.PromptHistory
}

// maxChange is how much of the change asked for a step keeps, in bytes.
const maxChange = 300

type writingsKey struct{}

// withWritings gathers what is written for a call the model's reply made, under the ctx it returns.
func withWritings(ctx context.Context, model string) (context.Context, *writings) {
	w := &writings{model: model, steps: map[string]store.PromptHistory{}}
	ctx, w.writers = radiance.WithWriters(ctx)
	ctx = queue.WithSteps(queue.WithWriter(ctx, model), w.led)
	return context.WithValue(ctx, writingsKey{}, w), w
}

func (w *writings) led(prompt string) store.PromptHistory {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.steps[prompt])
}

// wrote records that a prompt of ctx's call became another.
func wrote(ctx context.Context, from, to string, kind store.PromptStepKind, model string) {
	w, _ := ctx.Value(writingsKey{}).(*writings)
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if w == nil || from == to || to == "" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	steps := w.steps[from]
	if steps == nil && from != "" {
		steps = store.PromptHistory{{Step: store.StepChat, Model: w.model, Prompt: from}}
	}
	w.steps[to] = steps.With(store.PromptStep{Step: kind, Model: model, Prompt: to})
}

// models are those that wrote the prompts of a call to a tool that makes something: the chat's own
// where the call gives them, then any that wrote or reworded them.
func (w *writings) models(name, arguments string) []string {
	if w == nil || !rerunnable[name] {
		return nil
	}
	out := w.writers.All()
	var own struct{ Scenes int }
	_ = json.Unmarshal([]byte(arguments), &own)
	if own.Scenes == 0 && len(generatePrompts(arguments)) > 0 && w.model != "" {
		out = append([]string{w.model}, slices.DeleteFunc(out, func(m string) bool { return m == w.model })...)
	}
	return out
}
