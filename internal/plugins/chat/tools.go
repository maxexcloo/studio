package chat

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/tools"
	"strconv"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const writerProperty = `"model":{"type":"string","description":"A Radiance chat model to write with; omit for the default text model."}`

func (s *service) tools() map[string]plugin.Tool {
	promptSchema := plugin.Schema(writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."}`, `"prompt"`)
	return map[string]plugin.Tool{
		"suggest_negative": {Title: "Suggest Negative", Description: "Suggest a negative prompt for a visual generation.", InputSchema: promptSchema, Call: s.assistantTool("negative")},
		"suggest_loras": {Title: "Suggest LoRAs", Description: "Suggest suitable LoRAs from the generation model's catalogue.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model whose LoRAs to choose from."}`, `"prompt","generation_model"`), Call: s.assistantTool("loras")},
		"rewrite_prompt": {Title: "Rewrite Prompt", Description: "Enhance a generation prompt while preserving its intent, following the generation model's prompting guide and an Improve Prompt style.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model the prompt is for, whose prompting guide the rewrite follows."},"style":{"type":"string","description":"An Improve Prompt style id from library (styles of kind improve)."}`, `"prompt"`), Call: s.assistantTool("rewrite")},
		"fix_prompt": {Title: "Fix Prompt", Description: "Rewrite a generation prompt so its result avoids a reported problem, such as one inspect_image found.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt that went wrong."},"issue":{"type":"string","description":"What was wrong with the result."}`, `"prompt","issue"`), Call: s.assistantTool("fix")},
		"inspect_image": {Title: "Inspect Image", Call: s.inspectTool, InputSchema: plugin.Schema(
			`"model":{"type":"string","description":"A chat model that reads images; omit for the first available."},"id":{"type":"integer","description":"The gallery image."}`, `"id"`),
			Description: "Have a vision model check a gallery image for a clear defect or a mismatch with its prompt."},
		"suggest_prompt": {Title: "Suggest Prompt", Description: "Suggest focused alternatives for a generation prompt.", InputSchema: promptSchema, Call: s.assistantTool("suggest")},
		"animate": {Title: "Animate", Generates: true, Mutates: true, Routing: []string{"generation_model"}, Call: s.animateTool, InputSchema: plugin.Schema(writerProperty+`,
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":16,"description":"Images to animate or videos to extend from their last frame."},
"generation_model":{"type":"string","description":"The video model; omit for the default video model."},
"theme":{"type":"string","description":"An Animate theme id from library (styles of kind animate), or custom."},
"instruction":{"type":"string","description":"What should happen; required for custom."},
"modifiers":{"type":"array","items":{"type":"string"},"maxItems":3,"description":"Animate modifier ids from library to fold in."},
"seconds":{"type":"number","description":"Video length in seconds."},
"prompt":{"type":"string","description":"A finished motion prompt for one item, which skips the writer."}`, `"ids"`),
			Description: "Turn gallery images into videos, or extend videos, with a motion prompt Studio writes from a theme or instruction."},
		"edit_image": {Title: "Edit Image", Generates: true, Mutates: true, Routing: []string{"generation_model"}, Call: s.editTool, InputSchema: plugin.Schema(writerProperty+`,
"id":{"type":"integer","description":"The gallery image."},
"template":{"type":"string","description":"A change template id from library (styles of kind change)."},
"change":{"type":"string","description":"The change in the user's words, instead of a template."},
"mode":{"enum":["edit","recreate"],"description":"edit keeps the image as a reference; recreate reruns its prompt with the same seed."},
"generation_model":{"type":"string","description":"The image model to run the change on; defaults to the default edit model for edit, else the item's model."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(store.MaxImageCount)+`,"description":"Results to make."}`, `"id"`),
			Description: "Change a gallery image with a change template or the user's words: Studio rewrites its prompt and queues the edit."},
		"more_like_this": {Title: "More Like This", Generates: true, Mutates: true, Call: s.moreTool, InputSchema: plugin.Schema(writerProperty+`,
"id":{"type":"integer","description":"The gallery item."},
"scope":{"enum":["image","set"],"description":"Like this item, or like its whole set."},
"count":{"type":"integer","minimum":1,"maximum":4,"description":"New results to make."}`, `"id"`),
			Description: "Queue new results like a gallery item, or like its whole set, from freshly written variations of its prompt."},
	}
}

// writer is the chat model a tool writes with: the one named, or the default text model.
func (s *service) writer(ctx context.Context, a store.Account, model string) (string, error) {
	if model != "" {
		return model, nil
	}
	return tools.PickModel(ctx, s.Services, a, "chat", "")
}

// refused turns Chat's own refusals into messages a tool caller can act on.
func refused(value any, err error) (any, error) {
	for _, known := range []error{errInput, errModel, errGeneration, errReply, library.ErrStyle} {
		if errors.Is(err, known) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
	}
	return value, err
}

func (s *service) assistantTool(action string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, body json.RawMessage) (any, error) {
		var args struct {
			Model           string `json:"model"`
			Prompt          string `json:"prompt"`
			GenerationModel string `json:"generation_model"`
			Style           string `json:"style"`
			Issue           string `json:"issue"`
		}
		if err := plugin.Arguments(body, &args); err != nil {
			return nil, err
		}
		model, err := s.writer(ctx, a, args.Model)
		if err != nil {
			return refused(nil, err)
		}
		return refused(s.assist(ctx, a, assistantInput{Action: action, Model: model, Prompt: args.Prompt, GenerationModel: args.GenerationModel,
			TemplateID: args.Style, Issue: args.Issue}))
	}
}

func (s *service) inspectTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Model string `json:"model"`
		ID    int64  `json:"id"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	// Reading images stays on assistant.vision-model, not the text default.
	if args.Model == "" && s.Assistant != nil {
		args.Model = s.Assistant.Vision
	}
	model, err := s.writer(ctx, a, args.Model)
	if err != nil {
		return refused(nil, err)
	}
	return refused(s.Inspect(ctx, a, model, args.ID))
}

func (s *service) animateTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Model           string   `json:"model"`
		IDs             []int64  `json:"ids"`
		GenerationModel string   `json:"generation_model"`
		Theme           string   `json:"theme"`
		Instruction     string   `json:"instruction"`
		Modifiers       []string `json:"modifiers"`
		Seconds         float64  `json:"seconds"`
		Prompt          string   `json:"prompt"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var err error
	if args.Prompt == "" {
		if args.Model, err = s.writer(ctx, a, args.Model); err != nil {
			return refused(nil, err)
		}
	}
	if args.GenerationModel == "" {
		if args.GenerationModel, err = tools.PickModel(ctx, s.Services, a, "video", ""); err != nil {
			return refused(nil, err)
		}
	}
	return refused(s.Animate(ctx, a, AnimateInput{IDs: args.IDs, Model: args.Model, GenerationModel: args.GenerationModel, Theme: args.Theme,
		Instruction: args.Instruction, Modifiers: args.Modifiers, Seconds: args.Seconds, Prompt: args.Prompt}, true))
}

func (s *service) editTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Model           string `json:"model"`
		ID              int64  `json:"id"`
		Template        string `json:"template"`
		Change          string `json:"change"`
		Mode            string `json:"mode"`
		GenerationModel string `json:"generation_model"`
		Count           int    `json:"count"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return refused(s.Edit(ctx, a, EditInput{ID: args.ID, Model: args.Model, GenerationModel: args.GenerationModel,
		Template: args.Template, Change: args.Change, Mode: args.Mode, Count: args.Count}))
}

func (s *service) moreTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args MoreInput
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	model, err := s.writer(ctx, a, args.Model)
	if err != nil {
		return refused(nil, err)
	}
	args.Model = model
	return refused(s.More(ctx, a, args))
}
