package writer

import (
	"context"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Writings are who wrote the prompts of one of a chat's calls: the steps that led to each, by its
// words, which its jobs keep, and the models that answered.
type Writings struct {
	// model is the text model whose reply made the call.
	model   string
	writers *asking.Writers
	mu      sync.Mutex
	steps   map[string]provenance.PromptHistory
}

type writingsKey struct{}

// WritingsOf are those gathered for the call of ctx, or nil.
func WritingsOf(ctx context.Context) *Writings {
	w, _ := ctx.Value(writingsKey{}).(*Writings)
	return w
}

// WithWritings gathers what is written for a call the model's reply made, under the ctx it returns.
func WithWritings(ctx context.Context, model string) (context.Context, *Writings) {
	w := &Writings{model: model, steps: map[string]provenance.PromptHistory{}}
	ctx, w.writers = asking.WithWriters(ctx)
	ctx = prompthistory.WithSteps(prompthistory.WithWriter(ctx, model), w.led)
	return context.WithValue(ctx, writingsKey{}, w), w
}

func (w *Writings) led(prompt string) provenance.PromptHistory {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.steps[prompt])
}

// Wrote records that a prompt of ctx's call became another, by the step made, whose prompt that is.
func Wrote(ctx context.Context, from, to string, made provenance.PromptStep) {
	w := WritingsOf(ctx)
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if w == nil || from == to || to == "" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	steps := w.steps[from]
	if steps == nil && from != "" {
		steps = provenance.PromptHistory{{Step: provenance.StepChat, Model: w.model, Prompt: from}}
	}
	made.Prompt = to
	w.steps[to] = steps.With(made)
}

// skipped records that a prompt of ctx's call was to be written again and wasn't, and why. Two of a call that
// say the same share their steps.
func skipped(ctx context.Context, prompt, why string) {
	w := WritingsOf(ctx)
	if w == nil {
		return
	}
	prompt = strings.TrimSpace(prompt)
	w.mu.Lock()
	defer w.mu.Unlock()
	steps := w.steps[prompt]
	if steps == nil {
		steps = provenance.PromptHistory{{Step: provenance.StepChat, Model: w.model, Prompt: prompt}}
	}
	step := provenance.PromptStep{Step: provenance.StepSkipped, Detail: why, Prompt: prompt}
	if !slices.Contains(steps, step) {
		w.steps[prompt] = steps.With(step)
	}
}

// negated records the negative prompt written for a prompt of ctx's call.
func negated(ctx context.Context, prompt, negative, model string) {
	w := WritingsOf(ctx)
	if w == nil {
		return
	}
	prompt = strings.TrimSpace(prompt)
	w.mu.Lock()
	defer w.mu.Unlock()
	steps := w.steps[prompt]
	if steps == nil {
		steps = provenance.PromptHistory{{Step: provenance.StepChat, Model: w.model, Prompt: prompt}}
	}
	w.steps[prompt] = steps.With(provenance.PromptStep{Step: provenance.StepNegative, Model: model, Prompt: prompt, Negative: negative})
}

// Models are those that wrote the prompts of a call to a tool that makes something: the chat's own
// where the call gives them, then any that wrote or reworded them.
func (w *Writings) Models(arguments string) []string {
	if w == nil {
		return nil
	}
	out := w.writers.All()
	if len(promptlist.Of(arguments)) > 0 && w.model != "" {
		out = append([]string{w.model}, slices.DeleteFunc(out, func(m string) bool { return m == w.model })...)
	}
	return out
}
