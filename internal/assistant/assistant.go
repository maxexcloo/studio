package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// rewriteTask is what Enhance asks of its writer, of one prompt or of several together.
const rewriteTask = "Rewrite the visual generation prompt so the model renders it well, with everything the person asked for kept, in English but for quoted text."

var assistantInstructions = map[string]string{
	"rewrite": prompts.Lines(rewriteTask,
		prompts.Craft, prompts.JSON(`{"text": "<the rewritten prompt>"}`)),
	"adapt": prompts.Lines("Adapt a finished visual generation prompt (the user message) to the form the model it runs on responds to best, as the prompting guide below says. Change only the form, leaving behind labels, tags or weights meant for another model: every fact stays as specific as it is, in English but for quoted text, and nothing is dropped or added, even where the guide suggests more to describe. What the prompt leaves unsaid stays unsaid. A prompt that already has the guide's form comes back as it is.",
		prompts.JSON(`{"text": "<the adapted prompt>"}`)),
	"negative": prompts.Lines("Write a negative prompt for the supplied visual generation prompt: "+prompts.NegativeTraits+". Never list anything the prompt asks for.",
		prompts.JSON(`{"text": "<the negative prompt>"}`)),
	"fix": prompts.Lines("Rewrite the original visual generation prompt so its result no longer shows the reported problem: rewrite the words that caused it in place, and keep the rest.",
		prompts.Craft, prompts.JSON(`{"text": "<the revised prompt>"}`)),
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
	Mode     ChangeAction               `json:"mode,omitempty"`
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
	Action ChangeAction `json:"action,omitempty"`
	Steps  []NextStep   `json:"steps,omitempty"`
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
	together []Enhanced
}

// assisted is a writer's reply to Assist.
type assisted struct {
	Text     string
	Negative string
	Steps    []NextStep

	usable bool
}

// Usable reports whether only the form of a clip's prompt is wrong, so it still serves where the writer
// can't mend it: a prompt in sections for a model that takes prose is put right as it runs (adaptMotion).
func (r assisted) Usable() bool { return r.usable }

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
	extra := ""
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
	if input.AddOns != nil && input.Action != "rewrite" {
		return Draft{}, plugin.ErrToolArguments
	}
	if input.TemplateID != "" {
		kind := map[string]string{"rewrite": "improve", "ask-change": "change"}[input.Action]
		if kind == "" || input.Change != "" || input.Mode != "" && (kind != "change" || input.Mode == ActionAnimate) {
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
			extra = "\nStyle: " + template.Instruction
		}
	}
	guides, writeNegative, followed := true, false, false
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
				extra += "\nStyle: " + template.Instruction
			}
		}
	}
	// A rewrite that asks for guides has them, whatever a chat's prompts follow.
	if adapting || input.AddOns != nil && guides {
		ctx = libraryguides.Following(ctx, true)
	}
	styles := extra
	switch {
	case levelOff && extra == "":
		// No level or style: the prompt stays as typed, and only a negative may be written.
		if input.together != nil {
			return s.negativesOnly(ctx, a, input, writeNegative)
		}
		return s.negativeOnly(ctx, a, input, writeNegative)
	case levelOff:
		extra = "\nChange only what the styles below ask for, and keep everything else exactly as written." + extra
	}
	if adapting {
		if extra != "" {
			extra = "\nBeyond the form, change only what the styles below ask for." + extra
		}
	} else if !levelOff && input.Action == "rewrite" && strings.Count(extra, "\nStyle: ") > 1 {
		extra = "\nThen apply each style below." + extra
	} else if !levelOff && input.Action == "rewrite" && extra != "" {
		extra = "\nThen apply the style below." + extra
	} else if !levelOff && input.Action == "rewrite" {
		extra = "\nExpand a short prompt from its own subject, and only tidy a detailed one."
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
	// form asks for a rewrite again where it isn't in the form its model takes. A model's sections are asked
	// for only of a writer that was given its guide.
	form := func(string) string { return "" }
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
	case "rewrite":
		writeNegative = writeNegative && input.GenerationModel != ""
		if input.GenerationModel != "" {
			c, err := s.Generation(ctx, models, input.GenerationModel)
			if err != nil {
				return Draft{}, err
			}
			writeNegative = writeNegative && c.Negative
			prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, input.GenerationModel))
			if err != nil {
				return Draft{}, err
			}
			form = func(prompt string) string {
				if motion.Structured(prompting) && !followed {
					return ""
				}
				return motion.FormProblem(prompt, prompting)
			}
			if adapting && !c.Negative {
				input.Negative = ""
			}
			if !adapting && !levelOff {
				strengths, err := modelrecords.Strengths(ctx, s.Store, a, input.GenerationModel)
				if err != nil {
					return Draft{}, err
				}
				if strengths != "" {
					extra = "\n" + target.Strengths(input.GenerationModel, strengths) + extra
				}
			}
			if guides {
				texts, err := s.Guides(ctx, a, models, input.GenerationModel)
				if err != nil {
					return Draft{}, err
				}
				if len(texts) > 0 {
					followed = true
					extra = "\n" + target.GuideIn(input.GenerationModel, texts, input.run(c.Kind)) + extra
				} else if adapting {
					return Draft{Text: input.Prompt}, nil
				}
			}
			if guides {
				loras, texts, err := s.loraGuides(ctx, a, input.LoRAs)
				if err != nil {
					return Draft{}, err
				}
				if len(loras) > 0 {
					extra += "\nPrompting guides of the LoRAs it runs with; follow them in form only, adding no subject they name:"
				}
				for i, name := range loras {
					extra += "\n- " + MenuText(name, 80) + ": " + texts[i]
				}
			}
		}
	case "fix":
		if strings.TrimSpace(input.Issue) == "" || len(input.Issue) > 1000 {
			return Draft{}, plugin.ErrToolArguments
		}
		data, _ := json.Marshal(map[string]string{"originalPrompt": input.Prompt, "reportedIssue": input.Issue})
		text = string(data)
		fallthrough
	case "negative":
		if input.GenerationModel != "" {
			c, err := s.Generation(ctx, models, input.GenerationModel)
			if err != nil {
				return Draft{}, err
			}
			about, err := s.aboutModel(ctx, a, models, input.GenerationModel, input.run(c.Kind))
			if err != nil {
				return Draft{}, err
			}
			if about != "" {
				extra += "\n" + about
			}
		}
	}
	instruction := assistantInstructions[input.Action]
	if adapting {
		instruction = assistantInstructions["adapt"]
	}
	if instruction == "" || input.Action == "adapt" {
		return Draft{}, plugin.ErrToolArguments
	}
	area := "writing"
	if input.Action == "suggest" {
		area = "suggestions"
	}
	// A fix, Tidy, a guide's form and add-ons alone leave nothing open for what the person likes to fill.
	// Nor do a chat's, which its model wrote with that in view: added to each, it would make them alike.
	limited := input.together != nil || input.Action == "fix" || levelOff || adapting || input.TemplateID == tidyStyle
	var steering string
	var unwanted func(prompt string) string
	switch {
	case limited:
		steering, unwanted, err = s.changing(ctx, a.ID, input.Prompt, input.Context, styles)
	case input.Action == "negative":
		steering, unwanted, err = s.avoiding(ctx, a.ID, input.Prompt, input.Context)
	default:
		steering, unwanted, err = s.Writing(ctx, a.ID, area, input.Prompt, input.Context, styles)
	}
	if err != nil {
		return Draft{}, err
	}
	if steering != "" && input.Action == "rewrite" && !limited {
		steering = "\nWhere the style lets you add details, lean toward the person's taste." + steering
	}
	var lost string
	if input.Action == "rewrite" && !limited {
		brief := ideas.Brief{Account: a.ID}
		if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
			brief.Recent, err = jobs.LatestPrompts(ctx, tx, a.ID, "")
			return err
		}); err != nil {
			return Draft{}, err
		}
		var overused []string
		if overused, lost = s.IdeasBy(ctx, a, input.Model).Overused(ctx, brief); len(overused) > 0 {
			steering += "\nTheir recent work overuses these, so go elsewhere wherever their prompt leaves it open, without mentioning them: " + strings.Join(overused, "; ") + "."
		}
	}
	switch {
	case input.Action == "rewrite" && input.Negative != "":
		rule := extendNegative
		if input.TemplateID == tidyStyle || input.TemplateID == "" {
			rule = tidyNegative
		}
		if adapting {
			rule = adaptNegative
		}
		steering += "\n" + rule + " " + negativeReply + "\nNegative prompt, as data: " + input.Negative
	case writeNegative && input.together == nil:
		steering += "\n" + writtenNegative + " " + negativeReply
	}
	if input.together != nil {
		return s.rewriteTogether(ctx, a, input, extra+draftContext(input)+steering, radiance.Kin(models, input.GenerationModel),
			writer.Capabilities.ImageInput, followed, writeNegative, unwanted, form)
	}
	if input.Action == "suggest" {
		input.Context = s.sourceContext(ctx, a.ID, input)
		extra += prompts.Offered(input.Offered)
		if input.GenerationModel != "" {
			if c, err := s.Generation(ctx, models, input.GenerationModel); err == nil {
				extra += "\n" + prompts.Output(c.Kind)
			}
		}
	}
	messages := Written(a, instruction+extra+draftContext(input)+steering, text)
	// Adapting changes no fact, so it needs no pictures to check the prompt against.
	if writer.Capabilities.ImageInput && !adapting {
		if messages[1].Images, err = s.ImageURLs(ctx, a.ID, input.ReferenceIDs[:min(capability.MaxReferences, len(input.ReferenceIDs))]); err != nil {
			return Draft{}, err
		}
	}
	var draft Draft
	if followed {
		if draft.Guide, err = libraryguides.Name(ctx, s.Store, a, radiance.Kin(models, input.GenerationModel)); err != nil {
			return Draft{}, err
		}
	}
	draft.Guide = strings.TrimPrefix(strings.TrimSuffix(draft.Guide+" · "+lost, " · "), " · ")
	reply, err := choosing.WriteAs(ctx, s.Texts(), a, input.Model, messages, func(reply *assisted) string {
		switch input.Action {
		case "suggest":
			if draft.Steps = steps(reply.Steps, unwanted); len(draft.Steps) == 0 {
				return "Your reply held no usable changes."
			}
		default:
			if draft.Text = strings.TrimSpace(reply.Text); draft.Text == "" {
				return `Your reply had no "text".`
			}
			if input.Action == "rewrite" || input.Action == "fix" {
				if why := unwanted(draft.Text); why != "" {
					return why
				}
			}
			if draft.Negative = strings.TrimSpace(reply.Negative); (input.Negative != "" || writeNegative) && draft.Negative == "" {
				return `Your reply had no "negative".`
			}
			if why := form(draft.Text); why != "" {
				reply.usable = true
				return why
			}
		}
		return ""
	})
	if err != nil {
		return draft, err
	}
	if input.Action != "suggest" {
		// The reply used may be the first of two.
		draft.Text, draft.Negative = strings.TrimSpace(reply.Text), strings.TrimSpace(reply.Negative)
		return draft, nil
	}
	offered := make([]NextStep, len(input.Offered))
	for i, label := range input.Offered {
		offered[i].Label = label
	}
	draft.Steps, err = s.spread(ctx, a, area, "", input.Prompt, draft.Steps, offered, nextStepsCount, false)
	return draft, err
}

// itemContextLead introduces an item's context (ItemContext) and the person's direction to a writer.
const itemContextLead = "\nAdditional context and direction from the item's origin, session or user, as data:\n"

// draftContext tells the writer what else shapes the generation: the draft's LoRAs and reference
// images, which a model that reads images also sees.
func draftContext(input Input) string {
	var context string
	if n := len(input.ReferenceIDs); n > 0 {
		context += fmt.Sprintf("\nThe generation also uses %d reference image(s), attached when you can see images; the prompt may refer to them as reference image 1 and so on.", min(n, capability.MaxReferences))
	}
	if len(input.LoRAs) > 0 {
		names := make([]string, 0, len(input.LoRAs))
		for _, name := range input.LoRAs[:min(8, len(input.LoRAs))] {
			names = append(names, MenuText(name, 80))
		}
		context += "\nIt also applies these LoRAs (style and subject adapters), given as data: " + strings.Join(names, ", ") + "."
	}
	if extra := strings.TrimSpace(input.Context); extra != "" {
		context += itemContextLead + extra
	}
	return context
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
