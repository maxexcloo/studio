package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// words are the prompt and negative prompt a request sends, a long clip's prompt being its parts' in turn.
func words(params map[string]json.RawMessage) (prompt, negative string) {
	_ = json.Unmarshal(params["prompt"], &prompt)
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	if parts := ClipParts(params); len(parts) > 0 && parts[0].Prompt != "" {
		texts := make([]string, len(parts))
		for i, part := range parts {
			texts[i] = part.Prompt
		}
		prompt = strings.Join(texts, "\n\n")
	}
	return prompt, negative
}

// Note records on a running job the step an expand hook has just made to its request's words, which
// one that changed none isn't. A job from before steps were kept gets none.
func Note(job *store.Job, params map[string]json.RawMessage, kind store.PromptStepKind, model, detail string) {
	if !job.History.Began() {
		return
	}
	prompt, negative := words(params)
	job.History = job.History.With(store.PromptStep{Step: kind, Model: model, Detail: detail, Prompt: prompt, Negative: negative, Running: true})
}

// sending records the prompt job's request is about to go with, where its provider changed it since
// the step noting what is sent was made.
func (r *Reporter) sending(ctx context.Context, job store.Job, prompt string) error {
	last := len(job.History) - 1
	prompt = strings.TrimSpace(prompt)
	if last < 0 || job.History[last].Step != store.StepSent || job.History[last].Prompt == prompt {
		return nil
	}
	history := slices.Clone(job.History)
	history[last].Prompt = prompt
	return r.queue.db.SavePromptHistory(ctx, job.ID, history)
}

type writerKey struct{}

// WithWriter names the text model whose words the jobs queued under ctx run, such as a chat's.
func WithWriter(ctx context.Context, model string) context.Context {
	return context.WithValue(ctx, writerKey{}, model)
}

type movingKey struct{}

type stepsKey struct{}

// WithSteps gives the jobs queued under ctx the steps that led to a prompt, by the prompt.
func WithSteps(ctx context.Context, steps func(prompt string) store.PromptHistory) context.Context {
	return context.WithValue(ctx, stepsKey{}, steps)
}

// Beginning is the steps that led to a prompt queued under ctx, else one saying who asked for it, for
// what changes the prompt before its job is made.
func (q *Queue) Beginning(ctx context.Context, prompt, negative string) store.PromptHistory {
	led := ledBy(ctx, prompt, negative)
	if led == nil {
		step := origin(ctx, From(ctx))
		step.Prompt, step.Negative = prompt, negative
		led = led.With(step)
	}
	return led
}

// ledBy are the steps WithSteps knows led to a prompt under ctx, which ran with negative.
func ledBy(ctx context.Context, prompt, negative string) store.PromptHistory {
	steps, ok := ctx.Value(stepsKey{}).(func(string) store.PromptHistory)
	if !ok {
		return nil
	}
	led := steps(strings.TrimSpace(prompt))
	for i := range led {
		led[i].Negative = strings.TrimSpace(negative)
	}
	return led
}

// begin says where a new job's words began, from who asked for it, unless whoever made the job has:
// the steps of the item it runs again, or that item's prompt and what became of it, or the words alone.
// A prompt that isn't the one its steps led to was changed by whoever sent it.
func (q *Queue) begin(ctx context.Context, account int64, job *store.Job, params map[string]json.RawMessage) error {
	prompt, negative := words(params)
	if job.Kind == "upscale" || strings.TrimSpace(prompt) == "" {
		return nil
	}
	if job.RetryOf != 0 || ctx.Value(movingKey{}) != nil {
		if !job.History.Began() {
			// One from before steps were kept.
			job.History = append(store.PromptHistory{{Step: store.StepAsked, Prompt: prompt, Negative: negative}}, job.History...)
		}
		return nil
	}
	if !job.History.Began() {
		job.History = append(ledBy(ctx, prompt, negative), job.History...)
	}
	if err := q.recall(ctx, account, job); err != nil {
		return err
	}
	job.History = job.History.Against(negative)
	from := origin(ctx, store.Origin{Kind: job.Origin, Ref: job.OriginRef, Detail: job.OriginDetail})
	from.Prompt, from.Negative = prompt, negative
	if !job.History.Began() && job.ParentID != nil {
		made, err := q.parentSteps(ctx, account, *job, prompt, negative)
		if err != nil {
			return err
		}
		job.History = append(made, job.History...)
	}
	if !job.History.Began() {
		job.History = append(store.PromptHistory{from}, job.History...)
		return nil
	}
	switch from.Step {
	case store.StepTyped:
		from.Step = store.StepEdited
	case store.StepChat, store.StepMCP:
	default:
		return nil
	}
	job.History = job.History.With(from)
	return nil
}

// recall puts the steps that led to the prompt a history starts from in its place, where the item it
// was asked for with is the job's parent or on its Iterate trail.
func (q *Queue) recall(ctx context.Context, account int64, job *store.Job) error {
	if len(job.History) == 0 || job.History[0].Step != store.StepAsked {
		return nil
	}
	asked := job.History[0]
	var led store.PromptHistory
	if job.ParentID != nil {
		parent, err := q.db.Media(ctx, account, *job.ParentID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil && strings.TrimSpace(parent.Prompt) == strings.TrimSpace(asked.Prompt) {
			if led, err = q.db.MediaPromptHistory(ctx, account, parent.ID); err != nil {
				return err
			}
		}
	}
	if len(led) == 0 && strings.HasPrefix(job.OriginRef, "trail:") {
		var err error
		if led, err = q.db.TrailPromptHistory(ctx, account, job.OriginRef, asked.Prompt); err != nil {
			return err
		}
	}
	job.History = append(led.LedTo(asked.Prompt, asked.Negative), job.History[1:]...)
	return nil
}

// parentSteps are where a run of an item's own prompt starts: the steps that led to it, or, for that
// item made again with another prompt, the prompt it had.
func (q *Queue) parentSteps(ctx context.Context, account int64, job store.Job, prompt, negative string) (store.PromptHistory, error) {
	parent, err := q.db.Media(ctx, account, *job.ParentID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && strings.TrimSpace(parent.Prompt) == "" {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(parent.Prompt) != strings.TrimSpace(prompt) {
		if job.Action != "recreate" {
			return nil, nil
		}
		return store.PromptHistory(nil).LedTo(parent.Prompt, parent.Settings.Negative), nil
	}
	made, err := q.db.MediaPromptHistory(ctx, account, parent.ID)
	return made.LedTo(parent.Prompt, parent.Settings.Negative).Against(negative), err
}

// origin is the step a job's words began with when all that is known is who asked.
func origin(ctx context.Context, from store.Origin) store.PromptStep {
	writer, _ := ctx.Value(writerKey{}).(string)
	switch from.Kind {
	case "chat":
		return store.PromptStep{Step: store.StepChat, Model: writer}
	case "mcp":
		return store.PromptStep{Step: store.StepMCP, Detail: from.Detail}
	case "dream":
		return store.PromptStep{Step: store.StepDream, Detail: from.Detail}
	case "", store.OriginComposer, "compare":
		return store.PromptStep{Step: store.StepTyped}
	}
	return store.PromptStep{Step: store.StepAsked}
}
