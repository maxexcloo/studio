package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// assistantInstructions are what a project's or draft's writer is asked for.
var assistantInstructions = map[string]string{
	"brief": prompts.Lines("Write a short project brief for a visual series with a goal, an art direction and three ideas that belong together.",
		prompts.JSON(`{"text": "<the brief>"}`)),
	"style": prompts.Lines("Write the art direction for the supplied visual project in one or two sentences: medium, lighting, color and mood. Keep the intent of any current text.",
		prompts.JSON(`{"text": "<the art direction>"}`)),
	"avoid": prompts.Lines("List what the supplied visual project's results should avoid as a short comma-separated list of unwanted subjects, styles and defects, at most 30 words. Never list anything its brief asks for, and keep the entries of any current text.",
		prompts.JSON(`{"text": "<the list>"}`)),
	"name": prompts.Lines("Name the visual project the supplied brief describes in two to four words, in Title Case and Australian English spelling.",
		prompts.JSON(`{"text": "<the name>"}`)),
	"suggest": prompts.Lines(`Suggest twelve changes the person could apply to the supplied draft prompt; do not apply them. `+specificChanges+` Keep to what the draft settles and go furthest in what it leaves open.`,
		menuItems+" Each request is one sentence of 14 to 35 words saying what visibly changes.",
		prompts.JSON(`{"steps": [{"label": "<label>", "brief": "<short brief>", "request": "<the change>"}]}`)),
}

type Input struct {
	Action string `json:"action"`
	Model  string `json:"model"`
	Prompt string `json:"prompt,omitempty"`
	// Negative is a negative prompt Enhance rewrites in the same reply as the prompt.
	Negative        string `json:"-"`
	GenerationModel string `json:"generationModel,omitempty"`
	Issue           string `json:"issue,omitempty"`
	Change          string `json:"change,omitempty"`
	// Context is the person's direction for suggestions, edits, recreations and rewrites; Studio
	// adds an item's own origin context itself.
	Context string `json:"context,omitempty"`
	// TemplateID names an Improve Prompt style for rewrite (Enhance's level, off for none, or
	// settings.EnhanceGuides to only adapt the prompt to the model's guide) or a change template for ask-change.
	TemplateID string `json:"templateId,omitempty"`
	// AddOns are rewrite's Enhance add-ons (see settings.AddOnGuides); unset is Follow Guides alone.
	AddOns *[]string `json:"addOns,omitempty"`
	// Mode fixes ask-change's action, or next-steps' image changes to edits or recreations, or to
	// motion ideas with animate.
	Mode     rewriting.Action           `json:"mode,omitempty"`
	Settings map[string]json.RawMessage `json:"settings,omitempty"`
	// MediaID is the gallery item next-steps suggests changes to.
	MediaID int64 `json:"mediaId,omitempty"`
	// SourceID is the item a draft came from, whose own context its writers read.
	SourceID int64 `json:"sourceId,omitempty"`
	// LoRAs and ReferenceIDs are the draft's, which the prompt works with; an open change template's
	// writer reads the item's own LoRAs where they are unset.
	LoRAs        []string `json:"loras,omitempty"`
	ReferenceIDs []int64  `json:"referenceIds,omitempty"`
	// roles are a job's references' roles, in ReferenceIDs' order: empty for a job without any, and nil for a draft.
	roles []string
	// setAside are the words Taste always includes that a job's request goes against.
	setAside []string
	// together are a chat's prompts rewritten in one reply, in Prompt's place (EnhanceTogether), and asked
	// what the person said of them.
	together []string
	asked    string
	// Offered are the labels suggest already showed, which a refresh moves away from.
	Offered []string `json:"offered,omitempty"`
	// template is the change template Change came from, and picked its name where Pick for Me chose it.
	template templates.Template
	picked   string
	// Variants is how many prompts vary writes, and lets ask-change answer a request to vary with that many.
	Variants int `json:"variants,omitempty"`
}

type Draft struct {
	Text string `json:"text,omitempty"`
	// Summary names the approach Pick for Me chose for ask-change.
	Summary string `json:"summary,omitempty"`
	// Size or Aspect is the shape ask-change's template is made for, on Recreate.
	Size   string `json:"size,omitempty"`
	Aspect string `json:"aspect,omitempty"`
	// Name is the name character gave the person Text describes.
	Name string `json:"name,omitempty"`
	// Negative is rewrite's negative prompt, when it was given one.
	Negative string                     `json:"negative,omitempty"`
	LoRAs    []LoraPick                 `json:"loras,omitempty"`
	Patch    map[string]json.RawMessage `json:"patch,omitempty"`
	Ignored  []string                   `json:"ignored,omitempty"`
	// Action is the action ask-change chose for the patch.
	Action rewriting.Action `json:"action,omitempty"`
	Steps  []NextStep       `json:"steps,omitempty"`
	// Motion is next-steps' ideas for animating an image.
	Motion []NextStep `json:"motion,omitempty"`
	// Variations are the prompts vary wrote, or ask-change for a request to vary.
	Variations []string `json:"variations,omitempty"`
	// VariationSteps are the steps each of vary's prompts took from its idea, for Prompt History.
	VariationSteps []provenance.PromptHistory `json:"-"`
	// Writer is the text model that wrote the draft, and Guide the prompting guide a rewrite followed
	// and what was lost on the way, for Prompt History.
	Writer string `json:"writer,omitempty"`
	Guide  string `json:"guide,omitempty"`
	// together are the prompts EnhanceTogether rewrote.
	together []rewriting.Written
}

func (s *Service) Assist(ctx context.Context, a accounts.Account, input Input) (Draft, error) {
	ctx = asking.WithUncensored(s.Texts().Naming(ctx, a, input.Model), a.Access.Features["uncensoredModels"])
	if !a.Access.Features["promptAssistant"] {
		return Draft{}, accounts.FeatureError("promptAssistant")
	}
	if len(input.Context) > 2000 {
		return Draft{}, plugin.ErrToolArguments
	}
	ctx = settingAside(asking.WithJob(ctx, input.Action), input.setAside)
	if input.together != nil {
		ctx = asking.WithJob(ctx, batchJob)
	}
	adapting := input.Action == "rewrite" && input.TemplateID == settings.EnhanceGuides
	if adapting {
		if input.GenerationModel == "" {
			return Draft{}, plugin.ErrToolArguments
		}
		input.TemplateID = ""
	}
	// A rewrite with neither a level nor add-ons is the plain rewrite; with level off, only the
	// add-ons write.
	levelOff := input.Action == "rewrite" && !adapting && (input.TemplateID == enhanceOff || input.TemplateID == "" && input.AddOns != nil)
	if levelOff {
		input.TemplateID = ""
	}
	level := rewriting.Plain
	switch input.TemplateID {
	case "":
		if levelOff {
			level = rewriting.Off
		}
	case tidyStyle:
		level = rewriting.Tidy
	default:
		level = rewriting.Styled
	}
	var styles []string
	if input.AddOns != nil && input.Action != "rewrite" {
		return Draft{}, plugin.ErrToolArguments
	}
	if input.TemplateID != "" {
		kind := map[string]string{"rewrite": "improve", "ask-change": "change"}[input.Action]
		if kind == "" || input.Change != "" || input.Mode != "" && (kind != "change" || input.Mode == rewriting.ActionAnimate) {
			return Draft{}, plugin.ErrToolArguments
		}
		template, err := s.style(ctx, a, kind, input.TemplateID)
		if err != nil {
			return Draft{}, err
		}
		if input.Mode != "" && !template.Allows(string(input.Mode)) {
			return Draft{}, templates.ErrUnknown
		}
		if kind == "change" {
			if template.Pick {
				if template, err = s.pickChange(ctx, a, input, template); err != nil {
					return Draft{}, err
				}
				input.picked = template.Name
			}
			input.Change, input.template = template.Direction(), template
		} else {
			styles = append(styles, template.Instruction)
		}
	}
	guides, writeNegative := true, false
	if input.AddOns != nil {
		guides = adapting || slices.Contains(*input.AddOns, settings.AddOnGuides)
		for _, id := range *input.AddOns {
			switch id {
			case settings.AddOnGuides, settings.AddOnGuideNegative:
			case settings.AddOnNegative:
				writeNegative = input.Negative == ""
			default:
				template, err := s.style(ctx, a, "improve", id)
				if err != nil {
					return Draft{}, err
				}
				styles = append(styles, template.Instruction)
			}
		}
	}
	// A rewrite that asks for guides has them, whatever a chat's prompts follow.
	if adapting || input.AddOns != nil && guides {
		ctx = libraryguides.Following(ctx, true)
	}
	if levelOff && len(styles) == 0 {
		// No level or style: the prompt stays as typed, and only a negative may be written.
		if input.together != nil {
			return s.negativesOnly(ctx, a, input, writeNegative)
		}
		return s.negativeOnly(ctx, a, input, writeNegative)
	}
	if input.Action == "next-steps" {
		return s.nextSteps(ctx, a, input)
	}
	if input.Action == "character" {
		return s.writeCharacter(ctx, a, input)
	}
	text := input.Prompt
	if input.Action == "ask-change" {
		text = input.Change
	}
	if input.together != nil {
		raw, _ := json.Marshal(input.together)
		text = string(raw)
	}
	if strings.TrimSpace(text) == "" || len(text) > 16384 && input.together == nil || len(input.Change) > 16384 {
		return Draft{}, plugin.ErrToolArguments
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return Draft{}, err
	}
	writer, err := s.Texts().Ready(ctx, a, input.Model)
	if err != nil {
		return Draft{}, err
	}
	switch input.Action {
	case "loras", "ask-change", "vary":
		capabilities, err := s.Generation(ctx, models, input.GenerationModel)
		switch {
		case err != nil:
			return Draft{}, err
		case input.Action == "loras":
			input.Context = s.sourceContext(ctx, a.ID, input)
			return s.suggestLoRAs(ctx, a, input)
		case input.Action == "ask-change":
			return s.askChange(ctx, a, input, models, capabilities)
		default:
			input.Context = s.sourceContext(ctx, a.ID, input)
			return s.vary(ctx, a, input, models, capabilities, s.pictureOf(ctx, a, input.Model, cmp.Or(input.MediaID, input.SourceID)))
		}
	case "rewrite", "fix", "negative":
		if input.Action == "fix" && (strings.TrimSpace(input.Issue) == "" || len(input.Issue) > 1000) {
			return Draft{}, plugin.ErrToolArguments
		}
		request := input.request()
		request.Task = map[string]rewriting.Task{"fix": rewriting.Fix, "negative": rewriting.Negative}[input.Action]
		if adapting {
			request.Task = rewriting.Adapt
		}
		request.Level, request.Styles, request.WriteNegative = level, styles, writeNegative
		return s.rewritten(ctx, a, input, request, guides, models, writer)
	}
	return s.drafted(ctx, a, input, models, writer)
}

// rewritten gathers what request's writer should know, and has it write. guides says it follows the prompting
// guides of the model and its LoRAs.
func (s *Service) rewritten(ctx context.Context, a accounts.Account, input Input, request rewriting.Request, guides bool, models []radiance.Model, writer choosing.Choice) (Draft, error) {
	var draft Draft
	adapting, rewrites := request.Task == rewriting.Adapt, input.Action == "rewrite"
	request.WriteNegative = request.WriteNegative && input.GenerationModel != ""
	if input.GenerationModel != "" {
		c, err := s.Generation(ctx, models, input.GenerationModel)
		if err != nil {
			return Draft{}, err
		}
		request.WriteNegative = request.WriteNegative && c.Negative
		if adapting && !c.Negative {
			request.Negative = ""
		}
		request.Target.Model, request.Target.Run = input.GenerationModel, input.run(c.Kind)
		kin := radiance.Kin(models, input.GenerationModel)
		if request.Target.Prompting, err = s.Store.Models.Prompting(ctx, kin); err != nil {
			return Draft{}, err
		}
		if !adapting && request.Level != rewriting.Off {
			if request.Target.Strengths, err = modelrecords.Strengths(ctx, s.Store, a, input.GenerationModel); err != nil {
				return Draft{}, err
			}
		}
		if guides {
			if request.Target.Guide, err = s.Guides(ctx, a, models, input.GenerationModel); err != nil {
				return Draft{}, err
			}
			if adapting && len(request.Target.Guide) == 0 {
				return Draft{Text: input.Prompt}, nil
			}
		}
		if guides && rewrites {
			loras, texts, err := s.loraGuides(ctx, a, input.LoRAs)
			if err != nil {
				return Draft{}, err
			}
			for i, name := range loras {
				request.Target.LoRAs = append(request.Target.LoRAs, rewriting.LoRA{Name: name, Guide: texts[i]})
			}
		}
		if rewrites && len(request.Target.Guide) > 0 {
			if draft.Guide, err = libraryguides.Name(ctx, s.Store, a, kin); err != nil {
				return Draft{}, err
			}
		}
	}
	var err error
	switch {
	case request.Limited():
		request.Steering, request.Unwanted, err = s.changing(ctx, a.ID, input.Prompt, input.Context, request.StyleLines())
	case request.Task == rewriting.Negative:
		request.Steering, request.Unwanted, err = s.avoiding(ctx, a.ID, input.Prompt, input.Context)
	default:
		request.Steering, request.Unwanted, err = s.Writing(ctx, a.ID, "writing", input.Prompt, input.Context, request.StyleLines())
	}
	if err != nil {
		return Draft{}, err
	}
	var lost string
	if rewrites && !request.Limited() {
		brief := ideas.Brief{Account: a.ID}
		if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
			brief.Recent, err = jobs.LatestPrompts(ctx, tx, a.ID, "")
			return err
		}); err != nil {
			return Draft{}, err
		}
		request.Overused, lost = s.IdeasBy(ctx, a, input.Model).Overused(ctx, brief)
	}
	draft.Guide = strings.TrimPrefix(strings.TrimSuffix(draft.Guide+" · "+lost, " · "), " · ")
	// Adapting changes no fact, so it needs no pictures to check the prompt against.
	if writer.Capabilities.ImageInput && (!adapting || input.together != nil) {
		if request.Images, err = s.ImageURLs(ctx, a.ID, input.references()); err != nil {
			return Draft{}, err
		}
	}
	if input.together != nil {
		draft.together, err = s.rewriter(a, input.Model).Together(ctx, request)
		return draft, err
	}
	written, err := s.rewriter(a, input.Model).Prompt(ctx, request)
	draft.Text, draft.Negative = written.Prompt, written.Negative
	return draft, err
}

// rewriter is the text model as it changes prompts for the account.
func (s *Service) rewriter(a accounts.Account, model string) rewriting.Writer {
	return rewriting.Writer{Texts: s.Texts(), Account: a, Model: model}
}

// drafted writes a project's words, or suggests changes to a draft.
func (s *Service) drafted(ctx context.Context, a accounts.Account, input Input, models []radiance.Model, writer choosing.Choice) (Draft, error) {
	instruction := assistantInstructions[input.Action]
	if instruction == "" {
		return Draft{}, plugin.ErrToolArguments
	}
	area := "writing"
	if input.Action == "suggest" {
		area = "suggestions"
	}
	steering, unwanted, err := s.Writing(ctx, a.ID, area, input.Prompt, input.Context)
	if input.Action == "avoid" {
		steering, unwanted, err = s.avoiding(ctx, a.ID, input.Prompt, input.Context)
	}
	if err != nil {
		return Draft{}, err
	}
	if input.Action == "suggest" {
		input.Context = s.sourceContext(ctx, a.ID, input)
		instruction += prompts.Offered(input.Offered)
		if input.GenerationModel != "" {
			if c, err := s.Generation(ctx, models, input.GenerationModel); err == nil {
				instruction += "\n" + prompts.Output(c.Kind)
			}
		}
	}
	messages := prompts.Written(a, instruction+prompts.Beside(input.LoRAs, len(input.references()), input.Context)+steering, input.Prompt)
	if writer.Capabilities.ImageInput {
		if messages[1].Images, err = s.ImageURLs(ctx, a.ID, input.references()); err != nil {
			return Draft{}, err
		}
	}
	var draft Draft
	reply, err := choosing.WriteAs(ctx, s.Texts(), a, input.Model, messages, func(reply *struct {
		Text  string
		Steps []NextStep
	}) string {
		if input.Action == "suggest" {
			if draft.Steps = steps(reply.Steps, unwanted); len(draft.Steps) == 0 {
				return "Your reply held no usable changes."
			}
		} else if strings.TrimSpace(reply.Text) == "" {
			return `Your reply had no "text".`
		} else if input.Action == "brief" || input.Action == "style" {
			// Every picture of the project is written from these. A list of what to avoid is there to name it.
			return unwanted(reply.Text)
		}
		return ""
	})
	if err != nil {
		return draft, err
	}
	if input.Action != "suggest" {
		draft.Text = strings.TrimSpace(reply.Text)
		return draft, nil
	}
	offered := make([]NextStep, len(input.Offered))
	for i, label := range input.Offered {
		offered[i].Label = label
	}
	draft.Steps, err = s.spread(ctx, a, area, "", input.Prompt, draft.Steps, offered, nextStepsCount, false)
	return draft, err
}

func (s *Service) ServeAssist(ctx context.Context, a accounts.Account, in Input) (Draft, error) {
	ctx, writers := asking.WithWriters(ctx)
	draft, err := s.Assist(ctx, a, in)
	draft.Writer = writers.Last()
	if err == nil && in.Action == "ask-change" {
		s.Heard(ctx, a.ID, "", in.Change)
	}
	return draft, err
}
