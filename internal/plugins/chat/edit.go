package chat

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// EditInput changes one gallery image with a change template or the user's words. Edit keeps the
// image as the reference; recreate reruns its rewritten prompt with the same seed.
type EditInput struct {
	ID              int64  `json:"id"`
	Model           string `json:"model,omitempty"`
	GenerationModel string `json:"generationModel,omitempty"`
	Template        string `json:"template,omitempty"`
	Change          string `json:"change,omitempty"`
	Context         string `json:"context,omitempty"`
	Mode            string `json:"mode,omitempty"`
	Count           int    `json:"count,omitempty"`
}

type editResult struct {
	Prompt string      `json:"prompt"`
	Jobs   []store.Job `json:"jobs"`
}

// Edit rewrites the image's prompt through the prompt assistant, then queues the change. When the
// assistant fails or changes nothing, nothing is queued.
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
	if item.Kind != "image" {
		return editResult{}, plugin.ToolError{Message: "Choose an available image"}
	}
	if input.GenerationModel == "" && input.Mode == "edit" {
		work, _, err := s.Store.Work(ctx)
		if err != nil {
			return editResult{}, err
		}
		prefs, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return editResult{}, err
		}
		input.GenerationModel = work.For(prefs).EditModel
	}
	if input.GenerationModel == "" {
		input.GenerationModel = item.Model
	}
	if input.GenerationModel == "" {
		return editResult{}, plugin.ToolError{Message: "This image has no model: name a generation model that edits images, or set an Edit Model in Settings › Defaults"}
	}
	if input.Mode == "edit" {
		models, err := s.Radiance.Catalogue(ctx, s.Store, a)
		if err != nil {
			return editResult{}, err
		}
		if c, err := s.generation(ctx, models, input.GenerationModel); err != nil || !c.Edit {
			return editResult{}, plugin.ToolError{Message: "Choose a model that edits images"}
		}
	}
	model, err := s.writer(ctx, a, input.Model)
	if err != nil {
		return editResult{}, err
	}
	draft, err := s.assist(ctx, a, assistantInput{Action: "ask-change", Model: model, GenerationModel: input.GenerationModel,
		Prompt: item.Prompt, Change: input.Change, Context: s.combineContext(ctx, a.ID, item, input.Context), TemplateID: input.Template, Mode: changeAction(input.Mode)})
	if err != nil {
		return editResult{}, err
	}
	var prompt string
	if json.Unmarshal(draft.Patch["prompt"], &prompt) != nil || prompt == "" {
		return editResult{}, plugin.ToolError{Message: "That change doesn't alter what the image shows"}
	}
	reuse := queue.Reuse{Prompt: &prompt, Model: input.GenerationModel, Count: input.Count, Enhance: enhanceOff}
	if input.Mode == "edit" {
		reuse.Reference = true
	} else {
		reuse.SameSeed = true
	}
	jobs, _, err := s.Queue.Recreate(ctx, a, []int64{item.ID}, reuse)
	return editResult{Prompt: prompt, Jobs: jobs}, err
}

func (s *service) edit(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input EditInput
	if !plugin.Decode(w, r, &input) {
		return
	}
	result, err := s.Edit(r.Context(), a, input)
	if err == nil {
		s.heard(r.Context(), a.ID, "", input.Change)
	}
	if respond(w, err) {
		plugin.JSON(w, http.StatusAccepted, result)
	}
}
