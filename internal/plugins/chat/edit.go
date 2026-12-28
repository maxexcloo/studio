package chat

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// EditInput changes one gallery image or video with a change template or the user's words. Edit
// keeps the item as the reference (a clip on a video model that takes one); recreate reruns its
// rewritten prompt with the same seed.
type EditInput struct {
	ID              int64  `json:"id"`
	Model           string `json:"model,omitempty"`
	GenerationModel string `json:"generationModel,omitempty"`
	Template        string `json:"template,omitempty"`
	Change          string `json:"change,omitempty"`
	Context         string `json:"context,omitempty"`
	Mode            string `json:"mode,omitempty"`
	Count           int    `json:"count,omitempty"`
	// LoRAs run the change, none when empty; unset keeps the item's own on its own model.
	LoRAs *[]store.LoRA `json:"loras,omitempty"`
}

type editResult struct {
	Prompt  string   `json:"prompt"`
	Prompts []string `json:"prompts,omitempty"`
	// Summary names the approach Pick for Me chose.
	Summary string      `json:"summary,omitempty"`
	Jobs    []store.Job `json:"jobs"`
}

// Edit rewrites the item's prompt through the prompt assistant, then queues the change. When the
// assistant fails or changes nothing, nothing is queued. An image's edit runs on the Edit menu's
// model; a video's on its own model unless another is named.
func (s *service) Edit(ctx context.Context, a store.Account, input EditInput) (editResult, error) {
	if input.Mode == "" {
		input.Mode = "edit"
	}
	if (input.Template == "") == (input.Change == "") || input.Mode != "edit" && input.Mode != "recreate" {
		return editResult{}, plugin.ToolError{Message: "Give a template or a change, and edit or recreate"}
	}
	item, err := s.Store.Media(ctx, a.ID, input.ID)
	if err != nil {
		return editResult{}, err
	}
	if item.Kind != "image" && item.Kind != "video" {
		return editResult{}, plugin.ToolError{Message: "Choose an available image or video"}
	}
	if input.Mode == "recreate" {
		if err := s.Queue.SourceKept(ctx, a.ID, item); err != nil {
			return editResult{}, err
		}
	}
	if input.GenerationModel == "" && input.Mode == "edit" && item.Kind == "image" {
		prefs, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return editResult{}, err
		}
		if prefs.EditModel != nil {
			input.GenerationModel = *prefs.EditModel
		}
	}
	if input.GenerationModel == "" {
		input.GenerationModel = item.Model
	}
	if input.GenerationModel == "" {
		return editResult{}, plugin.ToolError{Message: "This " + item.Kind + " has no model: name a generation model that edits it"}
	}
	if input.Mode == "edit" {
		models, err := s.Radiance.Catalogue(ctx, s.Store, a)
		if err != nil {
			return editResult{}, err
		}
		c, err := s.generation(ctx, models, input.GenerationModel)
		if item.Kind == "image" && (err != nil || !c.Edit) {
			return editResult{}, plugin.ToolError{Message: "Choose a model that edits images"}
		}
		if item.Kind == "video" && (err != nil || c.Kind != "video" || c.VideoClips == 0) {
			return editResult{}, plugin.ToolError{Message: "Choose a video model that takes a clip"}
		}
	}
	model, err := s.writer(ctx, a, input.Model)
	if err != nil {
		return editResult{}, err
	}
	written, writers := radiance.WithWriters(ctx)
	draft, err := s.assist(written, a, assistantInput{Action: "ask-change", Model: model, GenerationModel: input.GenerationModel,
		MediaID: item.ID, Prompt: item.Prompt, Change: input.Change, Context: input.Context, TemplateID: input.Template, Mode: changeAction(input.Mode), Variants: input.Count})
	if err != nil {
		return editResult{}, err
	}
	made, err := s.Store.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil {
		return editResult{}, err
	}
	change := radiance.Truncate(input.Change, maxChange)
	if input.Template != "" {
		template, err := s.style(ctx, a, "change", input.Template)
		if err != nil {
			return editResult{}, err
		}
		change = template.Name
	}
	steps := func(kind store.PromptStepKind, prompt string) store.PromptHistory {
		return made.LedTo(item.Prompt, item.Settings.Negative).With(store.PromptStep{Step: kind, Model: writers.Last(), Detail: change, Prompt: prompt, Negative: item.Settings.Negative})
	}
	shape := store.Settings{Size: draft.Size, Aspect: draft.Aspect}
	if len(draft.Variations) > 0 {
		reuse := queue.Reuse{Settings: shape, LoRAs: input.LoRAs, Prompts: draft.Variations, Model: input.GenerationModel, Count: 1, Enhance: enhanceOff,
			History: func(prompt string) store.PromptHistory { return steps(store.StepVaried, prompt) }}
		if input.Mode == "edit" {
			reuse.Reference = true
		} else {
			reuse.SameSeed = true
		}
		jobs, _, err := s.Queue.Recreate(ctx, a, []int64{item.ID}, reuse)
		return editResult{Prompt: draft.Variations[0], Prompts: draft.Variations, Summary: draft.Summary, Jobs: jobs}, err
	}
	var prompt string
	if json.Unmarshal(draft.Patch["prompt"], &prompt) != nil || prompt == "" {
		return editResult{}, plugin.ToolError{Message: "That change doesn't alter what the " + item.Kind + " shows"}
	}
	reuse := queue.Reuse{Settings: shape, LoRAs: input.LoRAs, Prompt: &prompt, Model: input.GenerationModel, Count: input.Count, Enhance: enhanceOff,
		History: func(prompt string) store.PromptHistory { return steps(store.StepChanged, prompt) }}
	if input.Mode == "edit" {
		reuse.Reference = true
	} else {
		reuse.SameSeed = true
	}
	jobs, _, err := s.Queue.Recreate(ctx, a, []int64{item.ID}, reuse)
	return editResult{Prompt: prompt, Summary: draft.Summary, Jobs: jobs}, err
}

func (s *service) edit(ctx context.Context, a store.Account, in EditInput) (editResult, error) {
	result, err := s.Edit(ctx, a, in)
	if err == nil {
		s.heard(ctx, a.ID, "", in.Change)
	}
	return result, err
}
