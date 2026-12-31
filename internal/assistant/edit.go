package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/tools"
	"github.com/maxexcloo/studio/internal/wording"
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
	// Area keeps an image's edit to that part of it, its prompt then Change as given: the
	// instruction for the part, as Inspect's Repair words it.
	Area *Area `json:"area,omitempty"`
	// LoRAs run the change, none when empty; unset keeps the item's own on its own model.
	LoRAs *[]provenance.LoRA `json:"loras,omitempty"`
}

type editResult struct {
	Prompt  string   `json:"prompt"`
	Prompts []string `json:"prompts,omitempty"`
	// Summary names the approach Pick for Me chose.
	Summary string     `json:"summary,omitempty"`
	Jobs    []jobs.Job `json:"jobs"`
}

// Edit rewrites the item's prompt through the prompt assistant, then queues the change. When the
// assistant fails or changes nothing, nothing is queued. An image's edit runs on the Edit menu's
// model; a video's on its own model unless another is named.
func (s *Service) Edit(ctx context.Context, a accounts.Account, input EditInput) (editResult, error) {
	if input.Mode == "" {
		input.Mode = "edit"
	}
	if (input.Template == "") == (input.Change == "") || input.Mode != "edit" && input.Mode != "recreate" {
		return editResult{}, plugin.ToolError{Message: "Give a template or a change, and edit or recreate"}
	}
	item, err := s.Store.Items.Media(ctx, a.ID, input.ID)
	if err != nil {
		return editResult{}, err
	}
	if item.Kind != "image" && item.Kind != "video" {
		return editResult{}, plugin.ToolError{Message: "Choose an available image or video"}
	}
	if input.Area != nil {
		return s.editArea(ctx, a, item, input)
	}
	if input.Mode == "recreate" {
		if err := jobrequest.SourceKept(ctx, s.Store, a.ID, item); err != nil {
			return editResult{}, err
		}
	}
	if input.GenerationModel == "" && input.Mode == "edit" && item.Kind == "image" {
		if input.GenerationModel, err = tools.EditModel(ctx, s.Services, a); err != nil {
			return editResult{}, err
		}
	}
	if input.GenerationModel == "" {
		input.GenerationModel = item.Model
	}
	if input.GenerationModel == "" {
		return editResult{}, plugin.ToolError{Message: "This " + item.Kind + " has no model: name a generation model that edits it"}
	}
	if input.Mode == "edit" {
		models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
		if err != nil {
			return editResult{}, err
		}
		c, err := s.Generation(ctx, models, input.GenerationModel)
		if item.Kind == "image" && (err != nil || !c.Edit) {
			return editResult{}, plugin.ToolError{Message: "Choose a model that edits images"}
		}
		if item.Kind == "video" && (err != nil || c.Kind != "video" || c.VideoClips == 0) {
			return editResult{}, plugin.ToolError{Message: "Choose a video model that takes a clip"}
		}
	}
	model, err := s.Texts().TextModel(ctx, a, input.Model)
	if err != nil {
		return editResult{}, err
	}
	var loras []string
	if input.LoRAs != nil {
		loras = make([]string, len(*input.LoRAs))
		for i, l := range *input.LoRAs {
			loras[i] = l.Name
		}
	}
	written, writers := asking.WithWriters(ctx)
	draft, err := s.Assist(written, a, Input{Action: "ask-change", LoRAs: loras, Model: model, GenerationModel: input.GenerationModel,
		MediaID: item.ID, Prompt: item.Prompt, Change: input.Change, Context: input.Context, TemplateID: input.Template, Mode: rewriting.Action(input.Mode), Variants: input.Count})
	if err != nil {
		return editResult{}, err
	}
	made, err := s.Store.Items.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil {
		return editResult{}, err
	}
	change := wording.Truncate(input.Change, maxChange)
	if input.Template != "" {
		template, err := s.style(ctx, a, "change", input.Template)
		if err != nil {
			return editResult{}, err
		}
		change = cmp.Or(draft.Summary, template.Name)
	}
	steps := func(kind provenance.PromptStepKind, prompt string) provenance.PromptHistory {
		var wrote provenance.PromptHistory
		if i := slices.Index(draft.Variations, prompt); i >= 0 {
			wrote = draft.VariationSteps[i]
		}
		return variedFrom(made.LedTo(item.Prompt, item.Settings.Negative), wrote, provenance.PromptStep{Step: kind, Model: writers.Last(), Detail: change, Prompt: prompt, Negative: item.Settings.Negative})
	}
	shape := provenance.Settings{Size: draft.Size, Aspect: draft.Aspect}
	if len(draft.Variations) > 0 {
		reuse := jobrequest.Reuse{Settings: shape, LoRAs: input.LoRAs, Prompts: draft.Variations, Model: input.GenerationModel, Count: 1, Enhance: enhanceOff,
			History: func(prompt string) provenance.PromptHistory { return steps(provenance.StepVaried, prompt) }}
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
	reuse := jobrequest.Reuse{Settings: shape, LoRAs: input.LoRAs, Prompt: &prompt, Model: input.GenerationModel, Count: input.Count, Enhance: enhanceOff,
		History: func(prompt string) provenance.PromptHistory { return steps(provenance.StepChanged, prompt) }}
	if input.Mode == "edit" {
		reuse.Reference = true
	} else {
		reuse.SameSeed = true
	}
	jobs, _, err := s.Queue.Recreate(ctx, a, []int64{item.ID}, reuse)
	return editResult{Prompt: prompt, Summary: draft.Summary, Jobs: jobs}, err
}

// editArea queues a masked edit of an image's area, on the model Studio picks for masked edits
// unless one is named. The result joins the image's versions; the image itself stays as it is.
func (s *Service) editArea(ctx context.Context, a accounts.Account, item items.Media, input EditInput) (editResult, error) {
	prompt := strings.TrimSpace(input.Change)
	if item.Kind != "image" || input.Mode != "edit" || prompt == "" || len([]rune(prompt)) > seeing.MaxRepair || !input.Area.valid() {
		return editResult{}, plugin.ToolError{Message: "An area is part of an image, in percent, edited with a change that says what to change there"}
	}
	model, err := s.AreaModel(ctx, a, item, input.GenerationModel)
	if err != nil {
		return editResult{}, err
	}
	mask, err := input.Area.mask(item.Width, item.Height)
	if err != nil {
		return editResult{}, err
	}
	made, err := s.Store.Items.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil {
		return editResult{}, err
	}
	count := int64(max(1, input.Count))
	in := jobs.JobInput{Prompt: prompt, Mask: mask, Enhance: enhanceOff, EnhanceAddOns: &[]string{},
		Settings: provenance.Settings{Count: &count, References: []provenance.Reference{{ID: item.ID, Role: "reference"}}}}
	if s.ModelCard(ctx, a, model).Feather {
		in.Feather = new(softness(item))
	}
	if input.LoRAs != nil {
		in.LoRAs = slices.Clone(*input.LoRAs)
	} else if model == item.Model {
		in.LoRAs = slices.Clone(item.Settings.LoRAs)
	}
	job := in.Job("image", s.Queue.ProviderOf("image", model))
	job.Model, job.ParentID, job.Action = model, &item.ID, "edit"
	job.History = made.LedTo(item.Prompt, item.Settings.Negative).With(provenance.PromptStep{Step: provenance.StepFixed, Prompt: prompt})
	if job, err = s.Queue.Admit(ctx, a, job); err != nil {
		return editResult{}, err
	}
	return editResult{Prompt: prompt, Jobs: []jobs.Job{job}}, nil
}

// AreaModel is the model an area's edit runs on: the one named, which must take a mask, else Studio's pick.
func (s *Service) AreaModel(ctx context.Context, a accounts.Account, item items.Media, named string) (string, error) {
	if named == "" {
		return tools.MaskModel(ctx, s.Services, a, item)
	}
	if !s.ModelCard(ctx, a, named).Inpaint {
		return "", plugin.ToolError{Message: "That model can't edit only part of an image; leave the model out for one that does"}
	}
	return named, nil
}

func (s *Service) ServeEdit(ctx context.Context, a accounts.Account, in EditInput) (editResult, error) {
	result, err := s.Edit(ctx, a, in)
	if err == nil {
		s.Heard(ctx, a.ID, "", in.Change)
	}
	return result, err
}
