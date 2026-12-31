// Package prompthistory records the steps a job's words took, from who wrote them to what is sent, as
// Prompt History shows them.
package prompthistory

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Words are the prompt and negative prompt a request sends, a long clip's prompt being its parts' in turn.
func Words(params map[string]json.RawMessage) (prompt, negative string) {
	_ = json.Unmarshal(params["prompt"], &prompt)
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	if parts := jobrequest.ClipParts(params); len(parts) > 0 && parts[0].Prompt != "" {
		texts := make([]string, len(parts))
		for i, part := range parts {
			texts[i] = part.Prompt
		}
		prompt = strings.Join(texts, "\n\n")
	}
	return prompt, negative
}

// Note records on a running job the step an expand hook has just made to its request's words, which
// one that changed none isn't, unless it was skipped. A job from before steps were kept gets none.
func Note(job *jobs.Job, params map[string]json.RawMessage, kind provenance.PromptStepKind, model, detail string) {
	if !job.History.Began() {
		return
	}
	prompt, negative := Words(params)
	job.History = job.History.With(provenance.PromptStep{Step: kind, Model: model, Detail: detail, Prompt: prompt, Negative: negative, Running: true})
}

// Skip records on a running job something that was to be done for its words and wasn't, and why.
func Skip(job *jobs.Job, params map[string]json.RawMessage, why string) {
	Note(job, params, provenance.StepSkipped, "", why)
}

type writerKey struct{}

// WithWriter names the text model whose words the jobs queued under ctx run, such as a chat's.
func WithWriter(ctx context.Context, model string) context.Context {
	return context.WithValue(ctx, writerKey{}, model)
}

type stepsKey struct{}

// WithSteps gives the jobs queued under ctx the steps that led to a prompt, by the prompt.
func WithSteps(ctx context.Context, steps func(prompt string) provenance.PromptHistory) context.Context {
	return context.WithValue(ctx, stepsKey{}, steps)
}

// Beginning is the steps that led to a prompt queued under ctx, else one saying who asked for it, for
// what changes the prompt before its job is made.
func Beginning(ctx context.Context, prompt, negative string) provenance.PromptHistory {
	led := ledBy(ctx, prompt, negative)
	if led == nil {
		step := origin(ctx, jobrequest.From(ctx))
		step.Prompt, step.Negative = prompt, negative
		led = led.With(step)
	}
	return led
}

// ledBy are the steps WithSteps knows led to a prompt under ctx, which ran with negative.
func ledBy(ctx context.Context, prompt, negative string) provenance.PromptHistory {
	steps, ok := ctx.Value(stepsKey{}).(func(string) provenance.PromptHistory)
	if !ok {
		return nil
	}
	led := steps(strings.TrimSpace(prompt))
	// One written for the prompt came with its own step, and not before.
	from := max(0, slices.IndexFunc(led, func(s provenance.PromptStep) bool { return s.Step == provenance.StepNegative }))
	for i := range led[from:] {
		led[from+i].Negative = strings.TrimSpace(negative)
	}
	return led
}

// Begin says where a new job's words began, from who asked for it, unless whoever made the job has:
// the steps of the item it runs again, or that item's prompt and what became of it, or the words alone.
// A prompt that isn't the one its steps led to was changed by whoever sent it.
func Begin(ctx context.Context, db *items.Store, account int64, job *jobs.Job, params map[string]json.RawMessage) error {
	prompt, negative := Words(params)
	if job.Kind == "upscale" || strings.TrimSpace(prompt) == "" {
		return nil
	}
	if job.RetryOf != 0 || jobrequest.Moving(ctx) {
		if !job.History.Began() {
			// One from before steps were kept.
			job.History = append(provenance.PromptHistory{{Step: provenance.StepAsked, Prompt: prompt, Negative: negative}}, job.History...)
		}
		return nil
	}
	if !job.History.Began() {
		job.History = append(ledBy(ctx, prompt, negative), job.History...)
	}
	if err := recall(ctx, db, account, job); err != nil {
		return err
	}
	job.History = job.History.Against(negative)
	from := origin(ctx, provenance.Origin{Kind: job.Origin, Ref: job.OriginRef, Detail: job.OriginDetail})
	from.Prompt, from.Negative = prompt, negative
	if !job.History.Began() && job.ParentID != nil {
		made, err := parentSteps(ctx, db, account, *job, prompt, negative)
		if err != nil {
			return err
		}
		job.History = append(made, job.History...)
	}
	if !job.History.Began() {
		job.History = append(provenance.PromptHistory{from}, job.History...)
		return nil
	}
	switch from.Step {
	case provenance.StepTyped:
		from.Step = provenance.StepEdited
	case provenance.StepChat, provenance.StepMCP:
	default:
		return nil
	}
	job.History = job.History.With(from)
	return nil
}

// recall puts the steps that led to the prompt a history starts from in its place, where the item it
// was asked for with is the job's parent or on its Iterate trail.
func recall(ctx context.Context, db *items.Store, account int64, job *jobs.Job) error {
	if len(job.History) == 0 || job.History[0].Step != provenance.StepAsked {
		return nil
	}
	asked := job.History[0]
	var led provenance.PromptHistory
	if job.ParentID != nil {
		parent, err := db.Media(ctx, account, *job.ParentID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil && strings.TrimSpace(parent.Prompt) == strings.TrimSpace(asked.Prompt) {
			if led, err = db.MediaPromptHistory(ctx, account, parent.ID); err != nil {
				return err
			}
		}
	}
	if len(led) == 0 && strings.HasPrefix(job.OriginRef, "trail:") {
		var err error
		if led, err = db.TrailPromptHistory(ctx, account, job.OriginRef, asked.Prompt); err != nil {
			return err
		}
	}
	job.History = append(led.LedTo(asked.Prompt, asked.Negative), job.History[1:]...)
	return nil
}

// parentSteps are where a run of an item's own prompt starts: the steps that led to it, or, for that
// item made again with another prompt, the prompt it had.
func parentSteps(ctx context.Context, db *items.Store, account int64, job jobs.Job, prompt, negative string) (provenance.PromptHistory, error) {
	parent, err := db.Media(ctx, account, *job.ParentID)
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
		return provenance.PromptHistory(nil).LedTo(parent.Prompt, parent.Settings.Negative), nil
	}
	made, err := db.MediaPromptHistory(ctx, account, parent.ID)
	return made.LedTo(parent.Prompt, parent.Settings.Negative).Against(negative), err
}

// origin is the step a job's words began with when all that is known is who asked.
func origin(ctx context.Context, from provenance.Origin) provenance.PromptStep {
	writer, _ := ctx.Value(writerKey{}).(string)
	switch from.Kind {
	case "chat":
		return provenance.PromptStep{Step: provenance.StepChat, Model: writer}
	case "mcp":
		return provenance.PromptStep{Step: provenance.StepMCP, Detail: from.Detail}
	case "dream":
		return provenance.PromptStep{Step: provenance.StepDream, Detail: from.Detail}
	case "", provenance.OriginComposer, "compare":
		return provenance.PromptStep{Step: provenance.StepTyped}
	}
	return provenance.PromptStep{Step: provenance.StepAsked}
}

// Shown is a history as people read it, its models by name.
func Shown(ctx context.Context, db *models.Store, h provenance.PromptHistory) provenance.PromptHistory {
	if len(h) == 0 {
		return nil
	}
	return h.Shown(modelnames.Namer(ctx, db))
}
