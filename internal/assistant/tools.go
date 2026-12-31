package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

const writerProperty = `"model":{"type":"string","description":"A text model to write with; omit for the default text model."}`

// lorasProperty names the LoRAs a prompt is written for, which its writer is told of.
const lorasProperty = `"loras":{"type":"array","items":{"type":"string"},"maxItems":8,"description":"Names of the LoRAs it will run with, from loras, for the writer to work with; needs generation_model."}`

// tools are the assistant's tools for Chat and MCP.
func (s *Service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"suggest_negative": {Title: "Suggest Negative", Description: "Write a negative prompt for a generation prompt. Returns the text; queues nothing.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model the prompt is for, whose prompting guide the text follows."}`, `"prompt"`), Call: s.writingTool("negative")},
		"suggest_loras": {Title: "Suggest LoRAs", Description: "Pick up to three LoRAs from the generation model's catalogue that suit a prompt. Returns the picks; queues nothing. Tools take a pick's name; call it by its title in replies.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model whose LoRAs to choose from."}`, `"prompt","generation_model"`), Call: s.writingTool("loras")},
		"rewrite_prompt": {Title: "Rewrite Prompt", Description: "Rewrite a generation prompt so its model renders it well, keeping its intent, following the model's prompting guide and an Improve Prompt style, or so its result avoids a problem found in it. With variations it writes several versions instead. Returns the text; queues nothing.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"generation_model":{"type":"string","description":"The model the prompt is for, whose prompting guide the rewrite follows."},"style":{"type":"string","description":"An Improve Prompt style id from library (styles of kind improve), or off for add-ons alone."},
"add_ons":{"type":"array","items":{"type":"string"},"description":"Enhance add-ons: guides follows the model's prompting guide, negative also writes a negative prompt, or an Improve Prompt add-on style id. Omit for guides alone."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery image IDs the generation uses as references, for the writer to see."},
"context":{"type":"string","description":"What the user is after, for the writer to follow."},
"issue":{"type":"string","description":"What went wrong in this prompt's result, such as a problem inspect_image found, for the rewrite to fix instead; style and add-ons are then left out."},
"variations":{"type":"integer","minimum":2,"maximum":`+strconv.Itoa(rewriting.MaxVariations)+`,"description":"Write this many versions instead, each its own take on what vary names; needs generation_model, and leaves out style, add-ons and issue."},
"vary":{"type":"string","description":"With variations: what differs between them, in the user's words, such as the outfit; omit to take the prompt somewhere new each time."},
`+lorasProperty, `"prompt"`), Call: s.writingTool("rewrite")},
		"recreate_prompt": {Title: "Recreate Prompt", Call: s.recreateTool, InputSchema: plugin.Schema(
			`"id":{"type":"integer","description":"The gallery image or video."},"generation_model":{"type":"string","description":"The model to write the prompt for."}`, `"id","generation_model"`),
			Description: "Write a prompt that recreates a gallery image or video that has none, such as an upload, from what it shows, with the size, length and LoRAs to go with it. Returns them for generate; queues nothing. For an item with its own prompt use reuse."},
		"write_character": {Title: "Write Character", Call: s.characterTool, InputSchema: plugin.Schema(
			writerProperty+`,"words":{"type":"string","maxLength":4000,"description":"Who they are, in the user's words."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery image IDs that show them."}`, ""),
			Description: "Write a character's name and lasting appearance from words, pictures or both, or make someone up from neither. Returns them; saves nothing, so pass them to characters once the user agrees."},
		"draft_guide": {Title: "Draft Guide", Admin: true, Call: s.DraftGuideTool, InputSchema: plugin.Schema(
			writerProperty+`,"generation_model":{"type":"string","description":"The model that has no prompting guide."},"notes":{"type":"string","description":"What its source page says about prompting it."}`, `"generation_model"`),
			Description: "Draft a prompting guide for a generation model that has none, such as one just installed. Returns the draft as a Library guides record; saves nothing."},
		"inspect_image": {Title: "Inspect Image", Call: s.inspectTool, InputSchema: plugin.Schema(
			`"id":{"type":"integer","description":"The gallery image."},
"fault":{"type":"string","maxLength":`+strconv.Itoa(seeing.MaxFault)+`,"description":"What the user says is wrong, in their words, to find where it is instead. Name the thing by where it is or what it does, as the vision model can't tell a person's left from their right."},
"role":{`+plugin.Enum(prompts.CardRoles()...)+`,"description":"Which of a character's reference pictures (from characters) the image is, to check that it shows them the right number of times with nothing missing or extra. Leave out fault."},
"appearance":{"type":"string","maxLength":`+strconv.Itoa(maxAppearance)+`,"description":"With role: the character's appearance, so what it says of their body is no fault."}`, `"id"`),
			Description: "Have the assistant's vision model check a gallery image for a clear defect or a mismatch with its prompt, and return the issue, if any. With fault it finds that instead, to fix only that part: it returns the area (in percent) and the repair, an instruction that has the edit model put it right. Tell the user where the area is, as it can be wrong, then pass both to edit as area and change, the repair as it is unless the user wants something else."},
		"moodboard": {Title: "Moodboard", Call: s.MoodboardTool, InputSchema: plugin.Schema(
			`"ids":{"type":"array","items":{"type":"integer"},"minItems":3,"maxItems":10,"description":"Gallery image IDs."}`, `"ids"`),
			Description: "Find the look 3 to 10 gallery images share: a name, brief and style, with the model, size, LoRAs and a new prompt that make more like them. Pass those to generate, or to a Dream project; queues nothing. search takes the same IDs as similar."},
		"ideas": {Title: "Ideas", Description: "Come up with new pictures or clips for the user: Studio names several times as many ideas as asked for from the request and the user's taste, keeps those furthest from their recent work and one another, and writes each a finished prompt in the generation model's own form. Returns the prompts with how they were chosen; queues nothing, so pass the ones wanted to generate.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"What the ideas are for, in the user's words; omit to go by their taste alone."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(maxIdeas)+`,"description":"How many to return; omit for four."},
"kind":{"enum":["image","video"],"description":"What they make, where generation_model doesn't say; image when omitted."},
"generation_model":{"type":"string","description":"The model the prompts are for, whose prompting guide they follow."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery image IDs the ideas start from."},
`+lorasProperty, ""), Call: s.ideasTool},
		"suggest_prompt": {Title: "Suggest Prompt", Description: "Suggest four changes the person could make to a draft generation prompt, or six ways to animate a gallery image or carry on a clip, each with a label and a request in words. Applies and queues nothing; animate takes a motion's request as its instruction.", InputSchema: plugin.Schema(
			writerProperty+`,"prompt":{"type":"string","description":"The generation prompt to work on."},"animate":{"type":"integer","description":"A gallery image to suggest motion for, or a video to suggest what happens next in, instead of a prompt; asking again brings others."}`, ""), Call: s.writingTool("suggest")},
		"animate": {Title: "Animate & Extend", Mutates: true, Call: s.animateTool, InputSchema: plugin.Schema(writerProperty+`,
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":50,"description":"Images to animate or videos to extend from their last frame."},
"generation_model":{"type":"string","description":"The video model; omit for the default video model, or to extend videos on the model that made them."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(settings.MaxImageCount)+`,"description":"Videos per item for this request; omit for one."},
"theme":{"type":"string","description":"An Animate theme id from library (styles of kind animate), or custom; animate:best-fit follows the picture and animate:surprise-me takes it somewhere unexpected."},
"instruction":{"type":"string","description":"What should happen; required for custom."},
"modifiers":{"type":"array","items":{"type":"string"},"maxItems":3,"description":"Animate modifier ids from library to fold in."},
"seconds":{"type":"number","description":"Video length in seconds."},
"prompt":{"type":"string","description":"A finished motion prompt in the model's exact format for one item (skips the writer; prefer instruction so Studio formats it for the video model)."},
`+tools.LoRASchema, `"ids"`),
			Description: "Turn gallery images into videos, or extend videos, with a motion prompt Studio writes from a template or instruction."},
		"edit": {Title: "Edit", Mutates: true, Asks: asksArea, Call: s.editTool, InputSchema: plugin.Schema(writerProperty+`,
"id":{"type":"integer","description":"The gallery image or video."},
"template":{"type":"string","description":"A change template id from library (styles of kind change); change:best-fit brings out what the picture has and change:surprise-me takes it somewhere unexpected."},
"change":{"type":"string","description":"The change, instead of a template: the user's words or, with area, the instruction area asks for."},
"area":{"type":"object","additionalProperties":false,"description":"Change only this part of an image, in percent from its top left corner, as inspect_image finds a fault: the rest stays as it is, and change is the prompt as given, so write it as a direct instruction, not a description: name the thing by how it looks and where it is, then the finished result, for lettering both the wrong and the right word in quotes with the right one spelled out letter by letter, and end with `+seeing.KeepRest+`","properties":{"left":{"type":"number"},"top":{"type":"number"},"right":{"type":"number"},"bottom":{"type":"number"}},"required":["left","top","right","bottom"]},
"mode":{"enum":["edit","recreate"],"description":"edit keeps the item as a reference; recreate reruns its prompt with the same seed."},
"generation_model":{"type":"string","description":"The model to run the change on; defaults to the Edit menu's model for an image's edit, else the item's model. A video's edit needs a video model that takes a clip (models' videoClips)."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(settings.MaxImageCount)+`,"description":"Results to make for this request; omit to keep the image's own count."},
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

// asksArea holds an edit of one area until the person has seen where it is.
func asksArea(raw json.RawMessage) bool {
	var args struct {
		Area *Area `json:"area"`
	}
	return json.Unmarshal(raw, &args) == nil && args.Area != nil
}

func (s *Service) writingTool(action string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, body json.RawMessage) (any, error) {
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
			Variations      int       `json:"variations"`
			Vary            string    `json:"vary"`
			LoRAs           []string  `json:"loras"`
		}
		if err := plugin.Arguments(body, &args); err != nil {
			return nil, err
		}
		model, err := s.Texts().TextModel(ctx, a, args.Model)
		if err != nil {
			return Refused(nil, err)
		}
		if args.Animate > 0 {
			return Refused(s.Assist(ctx, a, Input{Action: "next-steps", Model: model, MediaID: args.Animate, Mode: rewriting.ActionAnimate}))
		}
		loras, err := s.namedLoRAs(ctx, a, args.GenerationModel, args.LoRAs)
		if err != nil {
			return Refused(nil, err)
		}
		do := action
		switch {
		case do != "rewrite":
		case args.Variations != 0 && (args.Variations < 2 || args.Variations > rewriting.MaxVariations || args.GenerationModel == ""), args.Variations == 0 && args.Vary != "":
			return nil, plugin.ErrToolArguments
		case args.Variations != 0:
			do = "vary"
		case args.Issue != "":
			do = "fix"
		}
		return Refused(s.Assist(ctx, a, Input{Action: do, Model: model, Prompt: args.Prompt, GenerationModel: args.GenerationModel,
			TemplateID: args.Style, Issue: args.Issue, ReferenceIDs: args.References, Context: args.Context, AddOns: args.AddOns,
			Change: args.Vary, Variants: args.Variations, LoRAs: loras}))
	}
}

// namedLoRAs are the LoRAs a tool's call names for a model, by the names Radiance has them under.
func (s *Service) namedLoRAs(ctx context.Context, a accounts.Account, model string, names []string) ([]string, error) {
	if len(names) == 0 {
		return nil, nil
	}
	if model == "" {
		return nil, plugin.ToolError{Message: "Name the generation_model the LoRAs run on"}
	}
	asked := make([]generation.AskedLoRA, len(names))
	for i, name := range names {
		asked[i].Name = name
	}
	found, err := tools.NamedLoRAs(ctx, s.Services, a, model, asked)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(*found))
	for i, l := range *found {
		out[i] = l.Name
	}
	return out, nil
}

// recreateTool writes the prompt Recreate does for an item without one, waiting for it.
func (s *Service) recreateTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID              int64  `json:"id"`
		GenerationModel string `json:"generation_model"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !a.Access.Features["promptAssistant"] {
		return Refused(nil, accounts.FeatureError("promptAssistant"))
	}
	model, err := tools.Model(ctx, s.Services, a, "", args.GenerationModel)
	if err != nil {
		return nil, err
	}
	item, err := s.recreatable(ctx, a, args.ID, model)
	if own, ok := errors.AsType[ownPrompt](err); ok {
		return nil, plugin.ToolError{Message: own.Error() + "; use reuse"}
	}
	if err != nil {
		return Refused(nil, err)
	}
	if item.saved.Model == model {
		return item.saved, nil
	}
	ctx, cancel := context.WithTimeout(ctx, recreateBudget)
	defer cancel()
	made, err := s.writeRecreation(ctx, a, item.Media, model)
	for _, said := range []error{choosing.ErrUnavailable, choosing.ErrNoVision, radiance.ErrRefused} {
		if errors.Is(err, said) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
	}
	return Refused(made, err)
}

// characterTool writes who a character is, as the character form's Write does.
func (s *Service) characterTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Model      string  `json:"model"`
		Words      string  `json:"words"`
		References []int64 `json:"references"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	model, err := s.Texts().TextModel(ctx, a, args.Model)
	if err != nil {
		return Refused(nil, err)
	}
	made, err := s.Assist(ctx, a, Input{Action: "character", Model: model, Prompt: args.Words, ReferenceIDs: args.References})
	return Refused(struct {
		Name       string `json:"name"`
		Appearance string `json:"appearance"`
	}{made.Name, made.Text}, err)
}

func (s *Service) inspectTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID         int64  `json:"id"`
		Fault      string `json:"fault"`
		Role       string `json:"role"`
		Appearance string `json:"appearance"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return Refused(s.Inspect(ctx, a, InspectRequest{MediaID: args.ID, Fault: args.Fault, Role: args.Role, Appearance: args.Appearance}))
}

func (s *Service) animateTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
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

		LoRAs []generation.AskedLoRA `json:"loras"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var err error
	if args.Prompt == "" {
		if args.Model, err = s.Texts().TextModel(ctx, a, args.Model); err != nil {
			return Refused(nil, err)
		}
	}
	switched := false
	if args.GenerationModel == "" {
		args.GenerationModel = s.clipModel(ctx, a, args.IDs)
	}
	if args.GenerationModel == "" || settings.IsSpeed(args.GenerationModel) {
		var video generation.Resolution
		video, err = tools.ResolveModel(ctx, s.Services, a, generation.RoleAnimate, args.GenerationModel)
		args.GenerationModel, switched = video.Model, video.Switched
	} else {
		args.GenerationModel, err = tools.Model(ctx, s.Services, a, "video", args.GenerationModel)
	}
	if err != nil {
		return Refused(nil, err)
	}
	named, err := tools.NamedLoRAs(ctx, s.Services, a, args.GenerationModel, args.LoRAs)
	if err != nil {
		return nil, err
	}
	var loras []provenance.LoRA
	if named != nil {
		loras = *named
	}
	if err := s.wantedAnimate(ctx, a, args.GenerationModel, args.IDs, loras); err != nil {
		return Refused(nil, err)
	}
	made, err := s.Animate(ctx, a, AnimateInput{IDs: args.IDs, Model: args.Model, GenerationModel: args.GenerationModel, Switched: switched, Theme: args.Theme,
		Instruction: args.Instruction, Modifiers: args.Modifiers, Seconds: args.Seconds, Prompt: args.Prompt, Count: args.Count, LoRAs: loras}, true)
	return Refused(struct {
		animateResult
		Note string `json:"note,omitempty"`
	}{made, notMade(made.Jobs)}, err)
}

// clipModel is the video model that made every one of the items, so extending them stays on it,
// or "" when they aren't all one model's videos or it is no longer listed.
func (s *Service) clipModel(ctx context.Context, a accounts.Account, ids []int64) string {
	model := ""
	for i, id := range ids {
		item, err := s.Store.Items.Media(ctx, a.ID, id)
		if err != nil || item.Kind != "video" || item.Model == "" || i > 0 && item.Model != model {
			return ""
		}
		model = item.Model
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return ""
	}
	if video, err := s.Generation(ctx, models, model); err != nil || video.Kind != "video" {
		return ""
	}
	return model
}

func (s *Service) editTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Model           string `json:"model"`
		ID              int64  `json:"id"`
		Template        string `json:"template"`
		Change          string `json:"change"`
		Mode            string `json:"mode"`
		GenerationModel string `json:"generation_model"`
		Count           int    `json:"count"`
		Area            *Area  `json:"area"`

		LoRAs []generation.AskedLoRA `json:"loras"`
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
		item, err := s.Store.Items.Media(ctx, a.ID, args.ID)
		if err != nil {
			return nil, err
		}
		if args.GenerationModel, err = s.AreaModel(ctx, a, item, args.GenerationModel); err != nil {
			return nil, err
		}
	}
	named, err := tools.NamedLoRAs(ctx, s.Services, a, args.GenerationModel, args.LoRAs)
	if err != nil {
		return nil, err
	}
	if err := s.wantedItem(ctx, a, args.ID, args.GenerationModel, args.Mode != "recreate", named); err != nil {
		return Refused(nil, err)
	}
	made, err := s.Edit(ctx, a, EditInput{ID: args.ID, Model: args.Model, GenerationModel: args.GenerationModel,
		Template: args.Template, Change: args.Change, Mode: args.Mode, Count: args.Count, LoRAs: named, Area: args.Area})
	return Refused(struct {
		editResult
		Note string `json:"note,omitempty"`
	}{made, notMade(made.Jobs)}, err)
}

func (s *Service) moreTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var input struct {
		ID              int64  `json:"id"`
		Scope           string `json:"scope"`
		Count           int    `json:"count"`
		Model           string `json:"model"`
		GenerationModel string `json:"generation_model"`
	}
	if err := plugin.Arguments(raw, &input); err != nil {
		return nil, err
	}
	args := MoreInput(input)
	model, err := s.Texts().TextModel(ctx, a, args.Model)
	if err != nil {
		return Refused(nil, err)
	}
	args.Model = model
	if args.GenerationModel, err = tools.Model(ctx, s.Services, a, "", args.GenerationModel); err != nil {
		return nil, err
	}
	if err := s.wantedItem(ctx, a, args.ID, args.GenerationModel, false, nil); err != nil {
		return Refused(nil, err)
	}
	made, err := s.More(ctx, a, args)
	return Refused(struct {
		Jobs []jobs.Job `json:"jobs"`
		Note string     `json:"note,omitempty"`
	}{made, notMade(made)}, err)
}

// notMade is what a tool says beside the jobs it queued (tools.NotMade), or "" where it queued none.
func notMade(queued []jobs.Job) string {
	if len(queued) == 0 {
		return ""
	}
	return tools.NotMade
}

func (s *Service) wantedAnimate(ctx context.Context, a accounts.Account, model string, ids []int64, loras []provenance.LoRA) error {
	card := s.ModelCard(ctx, a, model)
	if len(ids) == 0 {
		return tools.WantedSettings(ctx, s.Services, a, model, provenance.Settings{LoRAs: loras}, card)
	}
	for _, id := range ids {
		item, err := s.Store.Items.Media(ctx, a.ID, id)
		if err != nil {
			return err
		}
		settings := provenance.Settings{LoRAs: loras}
		if item.Width > 0 && item.Height > 0 && card.Kind != "" {
			settings.Size = card.Fit(float64(item.Width)/float64(item.Height), card.Area())
		}
		if err := tools.WantedSettings(ctx, s.Services, a, model, settings, card); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) wantedItem(ctx context.Context, a accounts.Account, id int64, model string, imageEdit bool, loras *[]provenance.LoRA) error {
	item, err := s.Store.Items.Media(ctx, a.ID, id)
	if err != nil {
		return err
	}
	effModel := model
	if effModel == "" && imageEdit && item.Kind == "image" {
		if effModel, err = tools.EditModel(ctx, s.Services, a); err != nil {
			return err
		}
	}
	effModel = cmp.Or(effModel, item.Model)
	var settings provenance.Settings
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
	return tools.WantedSettings(ctx, s.Services, a, effModel, settings, s.ModelCard(ctx, a, effModel))
}
