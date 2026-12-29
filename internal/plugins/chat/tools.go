package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

const writerProperty = `"model":{"type":"string","description":"A text model to write with; omit for the default text model."}`

// presetActions is what chat_presets does.
var presetActions = []string{"list", "save", "delete"}

func (s *service) tools() map[string]plugin.Tool {
	promptSchema := plugin.Schema(writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."}`, `"prompt"`)
	return map[string]plugin.Tool{
		"suggest_negative": {Title: "Suggest Negative", Description: "Write a negative prompt for a generation prompt. Returns the text; queues nothing.", InputSchema: promptSchema, Call: s.assistantTool("negative")},
		"suggest_loras": {Title: "Suggest LoRAs", Description: "Pick up to three LoRAs from the generation model's catalogue that suit a prompt. Returns the picks; queues nothing. Tools take a pick's name; call it by its title in replies.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model whose LoRAs to choose from."}`, `"prompt","generation_model"`), Call: s.assistantTool("loras")},
		"rewrite_prompt": {Title: "Rewrite Prompt", Description: "Rewrite a generation prompt so its model renders it well, keeping its intent, following the model's prompting guide and an Improve Prompt style, or so its result avoids a problem found in it. Returns the text; queues nothing.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model the prompt is for, whose prompting guide the rewrite follows."},"style":{"type":"string","description":"An Improve Prompt style id from library (styles of kind improve), or off for add-ons alone."},
"add_ons":{"type":"array","items":{"type":"string"},"description":"Enhance add-ons: guides follows the model's prompting guide, negative also writes a negative prompt, or an Improve Prompt add-on style id. Omit for guides alone."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery image IDs the generation uses as references, for the writer to see."},
"context":{"type":"string","description":"What the user is after, for the writer to follow."},
"issue":{"type":"string","description":"What went wrong in this prompt's result, such as a problem inspect_image found, for the rewrite to fix instead; style and add-ons are then left out."}`, `"prompt"`), Call: s.assistantTool("rewrite")},
		"draft_guide": {Title: "Draft Guide", Admin: true, Call: s.draftGuideTool, InputSchema: plugin.Schema(
			writerProperty+`,"generation_model":{"type":"string","description":"The model that has no prompting guide."},"notes":{"type":"string","description":"What its source page says about prompting it."}`, `"generation_model"`),
			Description: "Draft a prompting guide for a generation model that has none, such as one just installed. Returns the draft as a Library guides record; saves nothing."},
		"inspect_image": {Title: "Inspect Image", Call: s.inspectTool, InputSchema: plugin.Schema(
			`"id":{"type":"integer","description":"The gallery image."},
"fault":{"type":"string","maxLength":`+strconv.Itoa(maxFault)+`,"description":"What the user says is wrong, in their words, to find where it is instead. Name the thing by where it is or what it does (the hand on the pan), as the vision model can't tell a person's left from their right."}`, `"id"`),
			Description: "Have the assistant's vision model check a gallery image for a clear defect or a mismatch with its prompt, and return the issue, if any. With fault it finds that instead, to fix only that part: it returns the area (in percent) and the repair, an instruction that has the edit model put it right. Tell the user where the area is, as it can be wrong, then pass both to edit as area and change, the repair as it is unless the user wants something else."},
		"moodboard": {Title: "Moodboard", Call: s.moodboardTool, InputSchema: plugin.Schema(
			`"ids":{"type":"array","items":{"type":"integer"},"minItems":3,"maxItems":10,"description":"Gallery image IDs."}`, `"ids"`),
			Description: "Find the look 3 to 10 gallery images share: a name, brief and style, with the model, size, LoRAs and a new prompt that make more like them. Pass those to generate, or to a Dream project; queues nothing. search takes the same IDs as similar."},
		"suggest_prompt": {Title: "Suggest Prompt", Description: "Suggest four changes the person could make to a draft generation prompt, or six ways to animate a gallery image, each with a label and a request in words. Applies and queues nothing; animate takes a motion's request as its instruction.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"animate":{"type":"integer","description":"A gallery image to suggest motion for, instead of a prompt; asking again brings others."}`, ""), Call: s.assistantTool("suggest")},
		"chat_presets": {Title: "Chat Presets", Mutates: true, Asks: asksForEveryone, Call: s.presetsTool, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(presetActions...)+`,"description":"list presets, with one's whole instructions when named; save a new preset or changes to one, keeping what is left out; or delete one."},
"name":{"type":"string","description":"The preset."},
"rename":{"type":"string","description":"save: its new name."},
"everyone":{"type":"boolean","description":"save and delete: a preset offered to everyone, for administrators, instead of the user's own."},
"model":{"type":"string","description":"save: the chat model; a new preset needs one."},
"thinking":{`+plugin.Enum(store.Thinkings...)+`,"description":"save: how long the model thinks; empty for low on a cloud model and a local one's default."},
"instructions":{"type":"string","description":"save: standing instructions, in the user's words."},
"variety":{`+plugin.Enum(store.Varieties...)+`,"description":"save: how varied replies are; empty for the default."},
"servers":{"type":"array","items":{"type":"string"},"description":"save: IDs of the outside MCP servers it turns on, as other presets list them."},
"uncensored":{"type":"boolean","description":"save: list it only to accounts allowed uncensored models."}`, `"action"`),
			Description: "List, save or delete chat presets, the setups a new chat can start from: a model, thinking, instructions and variety. A user's own preset stands in for one offered to everyone by the same name. Change them only when the user asks."},
		"animate": {Title: "Animate & Extend", Mutates: true, Call: s.animateTool, InputSchema: plugin.Schema(writerProperty+`,
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":50,"description":"Images to animate or videos to extend from their last frame."},
"generation_model":{"type":"string","description":"The video model; omit for the default video model, or to extend videos on the model that made them."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(store.MaxImageCount)+`,"description":"Videos per item for this request; omit for one."},
"theme":{"type":"string","description":"An Animate theme id from library (styles of kind animate), or custom."},
"instruction":{"type":"string","description":"What should happen; required for custom."},
"modifiers":{"type":"array","items":{"type":"string"},"maxItems":3,"description":"Animate modifier ids from library to fold in."},
"seconds":{"type":"number","description":"Video length in seconds."},
"prompt":{"type":"string","description":"A finished motion prompt in the model's exact format for one item (skips the writer; prefer instruction so Studio formats it for the video model)."},
`+tools.LoRASchema, `"ids"`),
			Description: "Turn gallery images into videos, or extend videos, with a motion prompt Studio writes from a template or instruction."},
		"edit": {Title: "Edit", Mutates: true, Asks: asksArea, Call: s.editTool, InputSchema: plugin.Schema(writerProperty+`,
"id":{"type":"integer","description":"The gallery image or video."},
"template":{"type":"string","description":"A change template id from library (styles of kind change)."},
"change":{"type":"string","description":"The change, instead of a template: the user's words or, with area, the instruction area asks for."},
"area":{"type":"object","additionalProperties":false,"description":"Change only this part of an image, in percent from its top left corner, as inspect_image finds a fault: the rest stays as it is, and change is the prompt as given, so write it as a direct instruction, not a description: name the thing by how it looks and where it is, then the finished result, for lettering both the wrong and the right word in quotes with the right one spelled out letter by letter, and end with `+keepRest+`","properties":{"left":{"type":"number"},"top":{"type":"number"},"right":{"type":"number"},"bottom":{"type":"number"}},"required":["left","top","right","bottom"]},
"mode":{"enum":["edit","recreate"],"description":"edit keeps the item as a reference; recreate reruns its prompt with the same seed."},
"generation_model":{"type":"string","description":"The model to run the change on; defaults to the Edit menu's model for an image's edit, else the item's model. A video's edit needs a video model that takes a clip (models' videoClips)."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(store.MaxImageCount)+`,"description":"Results to make for this request; omit to keep the image's own count."},
`+tools.LoRASchema, `"id"`),
			Description: "Change a gallery image or video with a change template or the user's words: Studio rewrites its prompt in place and queues an edit of the item or a recreation with its seed. To fix one faulty part, find it with inspect_image and give its area."},
		"more_like_this": {Title: "More Like This", Mutates: true, Call: s.moreTool, InputSchema: plugin.Schema(writerProperty+`,
"id":{"type":"integer","description":"The gallery item."},
"scope":{"enum":["image","set"],"description":"Like this item, or like its whole set."},
"generation_model":{"type":"string","description":"The model to run them on; omit for the item's own."},
"count":{"type":"integer","minimum":1,"maximum":4,"description":"New results to make for this request; omit for two."}`, `"id"`),
			Description: "Queue new results like a gallery item, or like its whole set, from freshly written variations of its prompt."},
	}
}

// asksForEveryone holds a change to the presets offered to everyone until the person allows it.
func asksForEveryone(raw json.RawMessage) bool {
	var args struct {
		Action   string `json:"action"`
		Everyone bool   `json:"everyone"`
	}
	return json.Unmarshal(raw, &args) == nil && args.Everyone && args.Action != "list"
}

// asksArea holds an edit of one area until the person has seen where it is.
func asksArea(raw json.RawMessage) bool {
	var args struct {
		Area *Area `json:"area"`
	}
	return json.Unmarshal(raw, &args) == nil && args.Area != nil
}

// writer is the chat model a tool writes with: the one named, else the account's uncensored one
// (UncensoredWriter), else the default text model.
func (s *service) writer(ctx context.Context, a store.Account, model string) (string, error) {
	if model != "" {
		return model, nil
	}
	usual, err := s.textModel(ctx, a, "")
	if own := s.UncensoredWriter(ctx, a).ID; own != "" && !s.localUncensored(ctx, usual) {
		return own, nil
	}
	return usual, err
}

// localUncensored reports whether a Radiance model is uncensored, so uncensored writing
// keeps it even while it isn't loaded.
func (s *service) localUncensored(ctx context.Context, model string) bool {
	marked, err := s.Store.RestrictedModel(ctx, model)
	return err == nil && marked && !radiance.CloudModel(model)
}

// textModel is the chat model named, or the default text model.
func (s *service) textModel(ctx context.Context, a store.Account, model string) (string, error) {
	if model != "" {
		return model, nil
	}
	model, _, err := tools.PickModel(ctx, s.Services, a, "chat", "")
	return model, err
}

// refused turns Chat's own refusals into messages a tool caller can act on.
func refused(value any, err error) (any, error) {
	for _, known := range []error{errInput, errModel, errGeneration, errReply, library.ErrTemplate} {
		if errors.Is(err, known) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
	}
	return value, err
}

func (s *service) assistantTool(action string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, body json.RawMessage) (any, error) {
		var args struct {
			Model           string    `json:"model"`
			Prompt          string    `json:"prompt"`
			GenerationModel string    `json:"generation_model"`
			Style           string    `json:"style"`
			Issue           string    `json:"issue"`
			References      []int64   `json:"references"`
			Context         string    `json:"context"`
			AddOns          *[]string `json:"add_ons"`
			Animate         int64     `json:"animate"`
		}
		if err := plugin.Arguments(body, &args); err != nil {
			return nil, err
		}
		model, err := s.writer(ctx, a, args.Model)
		if err != nil {
			return refused(nil, err)
		}
		if args.Animate > 0 {
			return refused(s.assist(ctx, a, assistantInput{Action: "next-steps", Model: model, MediaID: args.Animate, Mode: actionAnimate}))
		}
		do := action
		if do == "rewrite" && args.Issue != "" {
			do = "fix"
		}
		return refused(s.assist(ctx, a, assistantInput{Action: do, Model: model, Prompt: args.Prompt, GenerationModel: args.GenerationModel,
			TemplateID: args.Style, Issue: args.Issue, ReferenceIDs: args.References, Context: args.Context, AddOns: args.AddOns}))
	}
}

func (s *service) inspectTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID    int64  `json:"id"`
		Fault string `json:"fault"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return refused(s.Inspect(ctx, a, args.ID, args.Fault))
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
		Count           int      `json:"count"`

		LoRAs []tools.LoRAArgument `json:"loras"`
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
	switched := false
	if args.GenerationModel == "" {
		args.GenerationModel = s.clipModel(ctx, a, args.IDs)
	}
	if args.GenerationModel == "" {
		args.GenerationModel, switched, err = tools.PickModel(ctx, s.Services, a, "video", "")
	} else {
		args.GenerationModel, err = tools.Model(ctx, s.Services, a, "video", args.GenerationModel)
	}
	if err != nil {
		return refused(nil, err)
	}
	named, err := tools.NamedLoRAs(ctx, s.Services, args.GenerationModel, args.LoRAs)
	if err != nil {
		return nil, err
	}
	var loras []store.LoRA
	if named != nil {
		loras = *named
	}
	if err := s.wantedAnimate(ctx, a, args.GenerationModel, args.IDs, loras); err != nil {
		return refused(nil, err)
	}
	return refused(s.Animate(ctx, a, AnimateInput{IDs: args.IDs, Model: args.Model, GenerationModel: args.GenerationModel, switched: switched, Theme: args.Theme,
		Instruction: args.Instruction, Modifiers: args.Modifiers, Seconds: args.Seconds, Prompt: args.Prompt, Count: args.Count, LoRAs: loras}, true))
}

// clipModel is the video model that made every one of the items, so extending them stays on it,
// or "" when they aren't all one model's videos or it is no longer listed.
func (s *service) clipModel(ctx context.Context, a store.Account, ids []int64) string {
	model := ""
	for i, id := range ids {
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil || item.Kind != "video" || item.Model == "" || i > 0 && item.Model != model {
			return ""
		}
		model = item.Model
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return ""
	}
	if video, err := s.generation(ctx, models, model); err != nil || video.Kind != "video" {
		return ""
	}
	return model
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
		Area            *Area  `json:"area"`

		LoRAs []tools.LoRAArgument `json:"loras"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var err error
	if args.GenerationModel, err = tools.Model(ctx, s.Services, a, "", args.GenerationModel); err != nil {
		return nil, err
	}
	if args.Area != nil {
		// Taste's rules read the model it runs on.
		item, err := s.Store.Media(ctx, a.ID, args.ID)
		if err != nil {
			return nil, err
		}
		if args.GenerationModel, err = s.areaModel(ctx, a, item, args.GenerationModel); err != nil {
			return nil, err
		}
	}
	named, err := tools.NamedLoRAs(ctx, s.Services, args.GenerationModel, args.LoRAs)
	if err != nil {
		return nil, err
	}
	if err := s.wantedItem(ctx, a, args.ID, args.GenerationModel, args.Mode != "recreate", named); err != nil {
		return refused(nil, err)
	}
	return refused(s.Edit(ctx, a, EditInput{ID: args.ID, Model: args.Model, GenerationModel: args.GenerationModel,
		Template: args.Template, Change: args.Change, Mode: args.Mode, Count: args.Count, LoRAs: named, Area: args.Area}))
}

func (s *service) moreTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var input struct {
		MoreInput
		GenerationModel string `json:"generation_model"`
	}
	if err := plugin.Arguments(raw, &input); err != nil {
		return nil, err
	}
	args := input.MoreInput
	args.GenerationModel = input.GenerationModel
	model, err := s.writer(ctx, a, args.Model)
	if err != nil {
		return refused(nil, err)
	}
	args.Model = model
	if args.GenerationModel, err = tools.Model(ctx, s.Services, a, "", args.GenerationModel); err != nil {
		return nil, err
	}
	if err := s.wantedItem(ctx, a, args.ID, args.GenerationModel, false, nil); err != nil {
		return refused(nil, err)
	}
	return refused(s.More(ctx, a, args))
}

func (s *service) modelCard(ctx context.Context, a store.Account, model string) queue.Capabilities {
	if model == "" || s.Radiance == nil {
		return queue.Capabilities{}
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return queue.Capabilities{}
	}
	card, err := s.generation(ctx, models, model)
	if err != nil {
		return queue.Capabilities{}
	}
	return card
}

func (s *service) wantedAnimate(ctx context.Context, a store.Account, model string, ids []int64, loras []store.LoRA) error {
	card := s.modelCard(ctx, a, model)
	if len(ids) == 0 {
		return tools.WantedSettings(ctx, s.Services, a, model, store.Settings{LoRAs: loras}, card)
	}
	for _, id := range ids {
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			return err
		}
		settings := store.Settings{LoRAs: loras}
		if item.Width > 0 && item.Height > 0 && card.Kind != "" {
			settings.Size = card.Fit(float64(item.Width)/float64(item.Height), card.Area())
		}
		if err := tools.WantedSettings(ctx, s.Services, a, model, settings, card); err != nil {
			return err
		}
	}
	return nil
}

func (s *service) wantedItem(ctx context.Context, a store.Account, id int64, model string, imageEdit bool, loras *[]store.LoRA) error {
	item, err := s.Store.Media(ctx, a.ID, id)
	if err != nil {
		return err
	}
	effModel := model
	if effModel == "" && imageEdit && item.Kind == "image" {
		prefs, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return err
		}
		if prefs.EditModel != nil {
			if effModel, err = tools.ResolveModel(ctx, s.Services, a, "edit", *prefs.EditModel); err != nil {
				return err
			}
		}
	}
	effModel = cmp.Or(effModel, item.Model)
	var settings store.Settings
	if effModel == item.Model {
		settings = item.Settings
		settings.LoRAs = slices.Clone(item.Settings.LoRAs)
		if settings.Size == "" && item.Width > 0 && item.Height > 0 {
			settings.Size = fmt.Sprintf("%dx%d", item.Width, item.Height)
		}
	}
	if loras != nil {
		settings.LoRAs = *loras
	}
	return tools.WantedSettings(ctx, s.Services, a, effModel, settings, s.modelCard(ctx, a, effModel))
}
