package chat

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func toolSchema(properties string, required string) json.RawMessage {
	return json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` + properties + `},"required":[` + required + `]}`)
}

const writerProperty = `"model":{"type":"string","description":"A Radiance chat model to write with; omit for the first available."}`

func (s *service) tools() map[string]plugin.Tool {
	promptSchema := toolSchema(writerProperty+`,"prompt":{"type":"string"}`, `"prompt"`)
	return map[string]plugin.Tool{
		"suggest_negative": {Title: "Suggest Negative", Description: "Suggest a negative prompt for a visual generation.", InputSchema: promptSchema, Call: s.assistantTool("negative")},
		"suggest_loras": {Title: "Suggest LoRAs", Description: "Suggest suitable LoRAs from the generation model's catalogue.", InputSchema: toolSchema(
			writerProperty+`,"prompt":{"type":"string"},"generation_model":{"type":"string"}`, `"prompt","generation_model"`), Call: s.assistantTool("loras")},
		"rewrite_prompt": {Title: "Rewrite Prompt", Description: "Enhance a generation prompt while preserving its intent.", InputSchema: promptSchema, Call: s.assistantTool("rewrite")},
		"suggest_prompt": {Title: "Suggest Prompt", Description: "Suggest focused alternatives for a generation prompt.", InputSchema: promptSchema, Call: s.assistantTool("suggest")},
		"animate": {Title: "Animate", Generates: true, Mutates: true, Call: s.animateTool, InputSchema: toolSchema(writerProperty+`,
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":16,"description":"Images to animate or videos to extend from their last frame."},
"generation_model":{"type":"string","description":"The video model; omit for the first available."},
"theme":{"type":"string","description":"An Animate theme id from library (styles of kind animate), or custom."},
"instruction":{"type":"string","description":"What should happen; required for custom."},
"modifiers":{"type":"array","items":{"type":"string"},"maxItems":3},
"seconds":{"type":"number"},
"prompt":{"type":"string","description":"A finished motion prompt for one item, which skips the writer."}`, `"ids"`),
			Description: "Turn gallery images into videos, or extend videos, with a motion prompt Studio writes from a theme or instruction."},
		"edit": {Title: "Edit Image", Generates: true, Mutates: true, Call: s.editTool, InputSchema: toolSchema(writerProperty+`,
"id":{"type":"integer"},
"template":{"type":"string","description":"A change template id from library (styles of kind change)."},
"change":{"type":"string","description":"The change in the user's words, instead of a template."},
"mode":{"enum":["edit","recreate"],"description":"edit keeps the image as a reference; recreate reruns its prompt with the same seed."},
"generation_model":{"type":"string","description":"Defaults to the item's model."},
"count":{"type":"integer","minimum":1,"maximum":8}`, `"id"`),
			Description: "Change a gallery image with a change template or the user's words: Studio rewrites its prompt and queues the edit."},
		"more_like_this": {Title: "More Like This", Generates: true, Mutates: true, Call: s.moreTool, InputSchema: toolSchema(writerProperty+`,
"id":{"type":"integer"},
"scope":{"enum":["image","set"]},
"count":{"type":"integer","minimum":1,"maximum":4}`, `"id"`),
			Description: "Queue new results like a gallery item, or like its whole set, from freshly written variations of its prompt."},
	}
}

// writer is the chat model a tool writes with: the one named, or the first available.
func (s *service) writer(ctx context.Context, a store.Account, model string) (string, error) {
	if model != "" {
		return model, nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return "", err
	}
	for _, m := range models {
		if m.Capabilities.Chat {
			return m.ID, nil
		}
	}
	return "", errModel
}

// firstModel is the first Radiance model of a kind the account may use.
func (s *service) firstModel(ctx context.Context, a store.Account, kind string) (string, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return "", err
	}
	for _, m := range models {
		if queue.ModelCapabilities(m).Kind == kind {
			return m.ID, nil
		}
	}
	return "", errGeneration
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
		}
		if err := plugin.Arguments(body, &args); err != nil {
			return nil, err
		}
		model, err := s.writer(ctx, a, args.Model)
		if err != nil {
			return refused(nil, err)
		}
		return refused(s.assist(ctx, a, assistantInput{Action: action, Model: model, Prompt: args.Prompt, GenerationModel: args.GenerationModel}))
	}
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
		if args.GenerationModel, err = s.firstModel(ctx, a, "video"); err != nil {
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
	if args.Mode == "" {
		args.Mode = "edit"
	}
	if (args.Template == "") == (args.Change == "") || args.Mode != "edit" && args.Mode != "recreate" {
		return nil, plugin.ToolError{Message: "Give a template or a change, and edit or recreate"}
	}
	item, err := s.Store.Media(ctx, a.ID, args.ID)
	if err != nil {
		return nil, err
	}
	if item.DeletedAt != nil || item.Kind != "image" {
		return nil, plugin.ToolError{Message: "Choose an available image"}
	}
	if args.GenerationModel == "" {
		args.GenerationModel = item.Model
	}
	model, err := s.writer(ctx, a, args.Model)
	if err != nil {
		return refused(nil, err)
	}
	settings := map[string]json.RawMessage{}
	settings["prompt"], _ = json.Marshal(item.Prompt)
	draft, err := s.assist(ctx, a, assistantInput{Action: "ask-change", Model: model, GenerationModel: args.GenerationModel,
		Change: args.Change, TemplateID: args.Template, Mode: args.Mode, Settings: settings})
	if err != nil {
		return refused(nil, err)
	}
	var prompt string
	if json.Unmarshal(draft.Patch["prompt"], &prompt) != nil || prompt == "" {
		return nil, plugin.ToolError{Message: "That change doesn't alter what the image shows"}
	}
	reuse := queue.Reuse{Prompt: &prompt, Model: args.GenerationModel, Count: args.Count}
	if args.Mode == "edit" {
		reuse.Reference = true
	} else {
		reuse.SameSeed = true
	}
	jobs, err := s.Queue.Recreate(ctx, a, []int64{item.ID}, reuse)
	return refused(map[string]any{"prompt": prompt, "jobs": jobs}, err)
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
