package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// comparative matches a relative phrase, such as "bigger hat", and quotation the exact words a change
// asks to show, such as a sign's, which belong in the prompt as they are.
var (
	comparative = regexp.MustCompile(`\b(?:bigger|smaller|larger|tinier|wider|narrower|taller|shorter|thicker|thinner|fuller|heavier|lighter|brighter|darker|longer|more|less)\s+[a-z]+`)
	quotation   = regexp.MustCompile(`"[^"]*"|“[^”]*”`)
)

// copiedComparative is the first relative phrase of a change that its rewritten prompt repeats and
// the earlier prompt didn't have, or nothing.
func copiedComparative(change, before, after string) string {
	phrases := func(text string) []string {
		return comparative.FindAllString(strings.ToLower(strings.Join(strings.Fields(text), " ")), -1)
	}
	asked, had := phrases(quotation.ReplaceAllString(change, ".")), phrases(before)
	for _, phrase := range phrases(after) {
		if slices.Contains(asked, phrase) && !slices.Contains(had, phrase) {
			return phrase
		}
	}
	return ""
}

// metaVariation matches a phrase that asks for a variation rather than showing one, such as "random outfit".
var metaVariation = regexp.MustCompile(`\b(?:random|varied|different|another)\s+[a-z]+`)

// copiedMeta is the first phrase of a variation that asks for one and the base prompt didn't have, or nothing.
func copiedMeta(before, after string) string {
	phrases := func(text string) []string {
		return metaVariation.FindAllString(strings.ToLower(strings.Join(strings.Fields(quotation.ReplaceAllString(text, ".")), " ")), -1)
	}
	had := phrases(before)
	for _, phrase := range phrases(after) {
		if !slices.Contains(had, phrase) {
			return phrase
		}
	}
	return ""
}

// maxVariations caps the prompts one request varies into, and defaultVariations is how many an unset count gives.
const (
	maxVariations     = 8
	defaultVariations = 4
)

// variationCount is how many variations a request asks for, in 2 to maxVariations.
func variationCount(n int) int {
	if n < 2 {
		return defaultVariations
	}
	return min(n, maxVariations)
}

// variationRules shape the prompts of every set of variations.
const variationRules = `Rewrite each variation as a complete standalone prompt, preserving subject identity and everything not being varied. ` + distinctVariations

// editVariationRules are variationRules for a model that is given the picture.
const editVariationRules = `Write each variation as an edit instruction of its own, in the form above. ` + distinctVariations

const distinctVariations = `Make one distinct, concrete visual choice per variation, never rewordings of one idea or abstract requests ("a random outfit", "varied lighting").`

// sameVariation is the overlap of what two variations change past which they are one idea.
const sameVariation = 0.7

// variations are a reply's usable prompts, without near-duplicates and those unwanted, or why fewer
// than two are.
func variations(change, before string, reply []string, unwanted func(prompt string) string) ([]string, string) {
	kept, seen, problem := []string{}, map[string]bool{}, ""
	for _, prompt := range reply {
		prompt = strings.TrimSpace(prompt)
		key := strings.ToLower(prompt)
		if prompt == "" || len(prompt) > 16384 || seen[key] {
			continue
		}
		if why := unwanted(prompt); why != "" {
			problem = why
			continue
		}
		if phrase := cmp.Or(copiedComparative(change, before, prompt), copiedMeta(before, prompt)); phrase != "" {
			problem = fmt.Sprintf("Your variations used the phrase %q; state a concrete, standalone visual choice in each instead.", phrase)
			continue
		}
		if slices.ContainsFunc(kept, func(other string) bool { return prompts.Overlap(prompt, other, before) >= sameVariation }) {
			problem = "Your variations repeated one idea in other words; make each a clearly different choice."
			continue
		}
		seen[key] = true
		kept = append(kept, prompt)
	}
	if len(kept) < 2 {
		return nil, cmp.Or(problem, `Your reply's "variations" held fewer than two distinct prompts.`)
	}
	return kept[:min(maxVariations, len(kept))], ""
}

// specificChanges grounds suggested changes in the picture.
const specificChanges = `Ground every suggestion in what is depicted here and any context below. Make each change clearly visible at a glance in concrete visual nouns—never minor polish or vague mood words—and have each of the four change something different.`

// menuItems shapes the menus of suggestions and next steps.
var menuItems = prompts.Data("the supplied text") + " " + prompts.Menu

// maxSuggestions caps the ideas and steps a reply offers so menus stay tight and scannable.
const maxSuggestions = 4

// nextStepsCount caps a next-steps menu of changes to four high-signal options, and
// nextStepsBudget bounds writing them in the background.
const (
	nextStepsCount  = 4
	nextStepsBudget = 2 * time.Minute
)

var assistantInstructions = map[string]string{
	"rewrite": prompts.Lines("Rewrite the visual generation prompt so the model renders it well. Keep every subject, detail, style, mood, framing and quoted text the person asked for, translating any other language into English.",
		prompts.Craft, prompts.JSON(`{"text": "<the rewritten prompt>"}`)),
	"adapt": prompts.Lines("Adapt a finished visual generation prompt (the user message) to the form the model it runs on responds to best, as the prompting guide below says. Keep exactly the same scene: every subject and how many there are, each one's age, appearance, clothing and action, the place, props, light, mood, style, camera, framing and quoted text stay as specific as they are, translated into English where they aren't quoted. Add nothing, drop nothing and change no fact, even where the guide suggests more to describe. Never invent an age, outfit, prop, location, room or background the prompt doesn't state; leave a setting it doesn't name unnamed. Change only the form: syntax, structure, order, length, formatting and emphasis, leaving behind any labels, tags or weights meant for another model. Where the guide wants a shorter prompt, tighten the wording and never the content. A prompt that already has the guide's form comes back as it is.",
		prompts.JSON(`{"text": "<the adapted prompt>"}`)),
	"negative": prompts.Lines("Write a negative prompt for the supplied visual generation prompt: "+prompts.NegativeTraits+". Never list anything the prompt asks for.",
		prompts.JSON(`{"text": "<the negative prompt>"}`)),
	"fix": prompts.Lines("Rewrite the original visual generation prompt so its result no longer shows the reported problem: rewrite the words that caused it in place. Preserve the subject, composition and style unless they caused the problem.",
		prompts.Craft, prompts.JSON(`{"text": "<the revised prompt>"}`)),
	"brief": prompts.Lines("Write a short project brief for a visual series with a goal, an art direction and three ideas that belong together.",
		prompts.JSON(`{"text": "<the brief>"}`)),
	"style": prompts.Lines("Write the art direction for the supplied visual project in one or two sentences: medium, lighting, color and mood. Keep the intent of any current text.",
		prompts.JSON(`{"text": "<the art direction>"}`)),
	"avoid": prompts.Lines("List what the supplied visual project's results should avoid as a short comma-separated list of unwanted subjects, styles and defects, at most 30 words. Never list anything its brief asks for, and keep the entries of any current text.",
		prompts.JSON(`{"text": "<the list>"}`)),
	"name": prompts.Lines("Name the visual project the supplied brief describes in two to four words, in Title Case and Australian English spelling.",
		prompts.JSON(`{"text": "<the name>"}`)),
	"suggest": prompts.Lines(`Suggest four concrete changes the person could apply to the supplied draft prompt; do not apply them. `+specificChanges+` Respect every explicit constraint in the draft and go furthest in what it leaves open.`,
		menuItems+" Write each request as one sentence of 14 to 35 words naming what is done, with what, and what visibly changes.",
		prompts.JSON(`{"steps": [{"label": "<label>", "brief": "<short brief>", "request": "<the change>"}]}`)),
}

var ErrReply = radiance.ErrUnusable

var ErrGeneration = errors.New("Choose a generation model that supports this action")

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
	// store.EnhanceGuides to only adapt the prompt to the model's guide) or a change template for ask-change.
	TemplateID string `json:"templateId,omitempty"`
	// AddOns are rewrite's Enhance add-ons (see store.AddOnGuides); unset is Follow Guides alone.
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
	// roles are a job's references' roles, in ReferenceIDs' order.
	roles []string
	// Offered are the labels suggest already showed, which a refresh moves away from.
	Offered []string `json:"offered,omitempty"`
	// template is the change template Change came from.
	template library.Template
	// Variants is how many prompts vary writes, and lets ask-change answer a request to vary with that many.
	Variants int `json:"variants,omitempty"`
}

// ChangeAction is how a change is carried out: edit the image itself, recreate it from the
// changed prompt with the same seed, or animate it.
type ChangeAction string

const (
	ActionEdit     ChangeAction = "edit"
	ActionRecreate ChangeAction = "recreate"
	ActionAnimate  ChangeAction = "animate"
)

// Choices lists every ChangeAction.
func (ChangeAction) Choices() []ChangeAction {
	return []ChangeAction{ActionEdit, ActionRecreate, ActionAnimate}
}

// NextStep is a menu item naming a change; ask-change writes it when the person chooses it.
type NextStep struct {
	Label   string `json:"label"`
	Brief   string `json:"brief,omitempty"`
	Request string `json:"request"`
	// kind is a motion idea's kind, which the item's next set leaves out.
	kind string
}

type LoraPick struct {
	Name string `json:"name"`
	// Title is what the Library calls it, for people.
	Title    string  `json:"title,omitempty"`
	Strength float64 `json:"strength"`
	Reason   string  `json:"reason"`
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
	// Writer is the text model that wrote the draft, and Guide the prompting guide a rewrite followed.
	Writer string `json:"writer,omitempty"`
	Guide  string `json:"guide,omitempty"`
}

func (s *Service) Assist(ctx context.Context, a store.Account, input Input) (Draft, error) {
	ctx = radiance.WithUncensored(s.named(ctx, a, input.Model), a.Access.Features["uncensoredModels"])
	if !a.Access.Features["promptAssistant"] {
		return Draft{}, store.FeatureError("promptAssistant")
	}
	if len(input.Context) > 2000 {
		return Draft{}, plugin.ErrToolArguments
	}
	ctx = radiance.WithJob(ctx, input.Action)
	extra := ""
	adapting := input.Action == "rewrite" && input.TemplateID == store.EnhanceGuides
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
			return Draft{}, library.ErrTemplate
		}
		if kind == "change" {
			if input.Change, err = template.Direction(ctx, s.Store, a, string(input.Mode), Seeded()); err != nil {
				return Draft{}, err
			}
			input.template = template
		} else {
			extra = "\nStyle: " + template.Instruction
		}
	}
	guides, writeNegative, followed := true, false, false
	if input.AddOns != nil {
		guides = adapting || slices.Contains(*input.AddOns, store.AddOnGuides)
		for _, id := range *input.AddOns {
			switch id {
			case store.AddOnGuides:
			case store.AddOnNegative:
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
	styles := extra
	switch {
	case levelOff && extra == "":
		// No level or style: the prompt stays as typed, and only a negative may be written.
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
		extra = "\nMatch the effort to the input: expand a short prompt without inventing unrelated subjects, and only tidy a detailed one."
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
	if strings.TrimSpace(text) == "" || len(text) > 16384 || len(input.Change) > 16384 {
		return Draft{}, plugin.ErrToolArguments
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return Draft{}, err
	}
	writer, err := s.assistantModel(ctx, a, input.Model)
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
			return s.vary(ctx, a, input, models, capabilities)
		}
	case "rewrite":
		writeNegative = writeNegative && input.GenerationModel != ""
		if input.GenerationModel != "" {
			c, err := s.Generation(ctx, models, input.GenerationModel)
			if err != nil {
				return Draft{}, err
			}
			writeNegative = writeNegative && c.Negative
			if adapting && !c.Negative {
				input.Negative = ""
			}
			if guides {
				texts, err := s.Guides(ctx, a, models, input.GenerationModel)
				if err != nil {
					return Draft{}, err
				}
				if len(texts) > 0 {
					followed = true
					extra = "\n" + input.guideOf(c.Kind, texts) + extra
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
	limited := input.Action == "fix" || levelOff || adapting || input.TemplateID == tidyStyle
	var steering string
	var unwanted func(prompt string) string
	if limited {
		steering, unwanted, err = s.changing(ctx, a.ID, input.Prompt, input.Context, styles)
	} else {
		steering, unwanted, err = s.Writing(ctx, a.ID, area, input.Prompt, input.Context, styles)
	}
	if err != nil {
		return Draft{}, err
	}
	if steering != "" && input.Action == "rewrite" && !limited {
		steering = "\nWhere the style lets you add details, lean toward the person's taste." + steering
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
	case writeNegative:
		steering += "\n" + writtenNegative + " " + negativeReply
	}
	if input.Action == "suggest" {
		input.Context = s.sourceContext(ctx, a.ID, input)
		extra += directions(Seeded(), "") + prompts.Offered(input.Offered)
		if input.GenerationModel != "" {
			if c, err := s.Generation(ctx, models, input.GenerationModel); err == nil {
				extra += "\n" + prompts.Output(c.Kind)
			}
		}
	}
	messages := Written(a, instruction+extra+draftContext(input)+steering, text)
	// Adapting changes no fact, so it needs no pictures to check the prompt against.
	if writer.Capabilities.ImageInput && !adapting {
		if messages[1].Images, err = s.ImageURLs(ctx, a.ID, input.ReferenceIDs[:min(queue.MaxReferences, len(input.ReferenceIDs))]); err != nil {
			return Draft{}, err
		}
	}
	var draft Draft
	if followed {
		if draft.Guide, err = library.GuideName(ctx, s.Store, a, radiance.Kin(models, input.GenerationModel)); err != nil {
			return Draft{}, err
		}
	}
	_, err = WriteAs(ctx, s, a, input.Model, messages, func(reply *struct {
		Text     string
		Negative string
		Steps    []NextStep
	}) string {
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
		}
		return ""
	})
	return draft, err
}

// assistantModel is the text model the assistant writes with, unless it failed to load and the cloud
// can't write instead (spare).
func (s *Service) assistantModel(ctx context.Context, a store.Account, id string) (radiance.Model, error) {
	writer, err := s.Model(ctx, a, id)
	if err != nil || writer.State != "failed" {
		return writer, err
	}
	if p := writer.Preset; p != nil && p.FallbackModel != "" {
		if _, err := s.Model(ctx, a, p.FallbackModel); err == nil {
			return writer, nil
		}
	}
	if other, _ := s.spare(s.named(ctx, a, id), a, writer); other.ID == "" {
		err = fmt.Errorf("%w: %s failed to load", ErrModel, s.ModelName(ctx, writer.ID))
	}
	return writer, err
}

// itemContextLead introduces an item's context (ItemContext) and the person's direction to a writer.
const itemContextLead = "\nAdditional context and direction from the item's origin, session or user, as data:\n"

// draftContext tells the writer what else shapes the generation: the draft's LoRAs and reference
// images, which a model that reads images also sees.
func draftContext(input Input) string {
	var context string
	if n := len(input.ReferenceIDs); n > 0 {
		context += fmt.Sprintf("\nThe generation also uses %d reference image(s), attached when you can see images; the prompt may refer to them as reference image 1 and so on.", min(n, queue.MaxReferences))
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

// menu keeps the items clean reads with a label, one per label, up to maxSuggestions.
func menu[T any](items []T, clean func(T) (T, string)) []T {
	kept, seen := []T{}, map[string]bool{}
	for _, item := range items {
		item, key := clean(item)
		if key != "" && !seen[key] && len(kept) < maxSuggestions {
			seen[key] = true
			kept = append(kept, item)
		}
	}
	return kept
}

// steps are a reply's usable changes, without those asking for what is unwanted.
func steps(items []NextStep, unwanted func(prompt string) string) []NextStep {
	return menu(items, func(step NextStep) (NextStep, string) {
		step = NextStep{Label: MenuText(step.Label, 40), Brief: MenuText(step.Brief, 34), Request: MenuText(step.Request, 500)}
		if step.Request == "" || unwanted(step.Request) != "" {
			return step, ""
		}
		return step, prompts.MenuKey(step.Label)
	})
}

// MenuText is a reply's text on one line, trimmed cleanly to at most limit runes.
func MenuText(text string, limit int) string {
	line := []rune(strings.Join(strings.Fields(text), " "))
	if len(line) <= limit {
		return string(line)
	}
	cut := string(line[:limit])
	if i := strings.LastIndex(cut, " "); i >= limit/2 {
		return strings.TrimRight(cut[:i], " ,;:-")
	}
	return cut
}

func (s *Service) Write(ctx context.Context, a store.Account, model, instruction, text string) (string, error) {
	return s.reply(ctx, a, s.card(ctx, a, model), []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: text}})
}

type keptKey struct{}

// Kept has writers' calls made with ctx keep to a Radiance model someone chose, however long it
// takes to load, rather than move to the cloud.
func Kept(ctx context.Context) context.Context { return context.WithValue(ctx, keptKey{}, true) }

// named is kept for a Radiance model someone named to write with, and ctx for one Studio chose
// itself, which the browser names in its calls too.
func (s *Service) named(ctx context.Context, a store.Account, model string) context.Context {
	if model == "" || radiance.CloudModel(model) {
		return ctx
	}
	if usual, _ := s.TextModel(ctx, a, ""); usual == model {
		return ctx
	}
	if model = s.modelID(ctx, a, model); model == "" || radiance.CloudModel(model) {
		return ctx
	}
	return Kept(ctx)
}

// spare is the cloud model that writes for the account while Radiance's model m isn't ready, and why
// it would: the account's own writer, else Studio's. It is empty where m is kept or the cloud's, or no cloud model the account may use is there and answering.
func (s *Service) spare(ctx context.Context, a store.Account, m radiance.Model) (radiance.Model, store.ModelReason) {
	if radiance.CloudModel(m.ID) || ctx.Value(keptKey{}) != nil || s.Assistant == nil || s.Cloud == nil || s.Cloud.Converse == nil || !a.Access.Features["cloudModels"] {
		return radiance.Model{}, ""
	}
	own := s.OwnWriter(ctx, a)
	if radiance.CloudModel(own.ID) {
		return own, own.Why
	}
	ctx = radiance.WithPreferred(radiance.WithAccount(ctx, a), radiance.Model{})
	if id, _ := s.Assistant.For(ctx); radiance.CloudModel(id) && !s.Assistant.CloudOut(ctx) {
		if usual, err := s.Model(ctx, a, s.Assistant.Named(ctx, id)); err == nil {
			return usual, store.ReasonDefault
		}
	}
	return radiance.Model{}, ""
}

// reply answers a writer's messages with m, as the preset that chose it sets it up where one did. Such
// a preset's fallback answers where m fails or refuses, or where m isn't ready and nobody named it.
// Only once neither can does Studio's usual order go on (answer).
func (s *Service) reply(ctx context.Context, a store.Account, m radiance.Model, messages []radiance.ChatMessage) (string, error) {
	p := m.Preset
	if p == nil {
		return s.answer(ctx, a, m, messages)
	}
	ctx, done := radiance.WithCall(ctx)
	defer done()
	if p.FallbackModel == "" {
		return s.answer(radiance.WithPreset(ctx, p), a, m, messages)
	}
	waits := wait
	if !radiance.CloudModel(m.ID) && ctx.Value(keptKey{}) == nil {
		waits = leave
	}
	reply, err := s.replyOf(radiance.WithPreset(ctx, p), m, messages, waits)
	if err == nil || ctx.Err() != nil {
		return reply, err
	}
	backup, ferr := s.Model(ctx, a, p.FallbackModel)
	if ferr == nil {
		slog.Info("A preset's fallback model writes", "job", radiance.Job(ctx), "trace", radiance.Trace(ctx), "model", m.ID, "fallback", backup.ID, "error", err)
		var other string
		if other, ferr = s.replyOf(radiance.Because(radiance.WithPreset(ctx, p.Backup()), backup.ID, store.ReasonFallback), backup, sightless(backup, messages), wait); ferr == nil {
			return other, nil
		}
	}
	slog.Warn("A preset's fallback model didn't answer either", "job", radiance.Job(ctx), "trace", radiance.Trace(ctx), "model", p.FallbackModel, "error", ferr)
	if errors.Is(err, radiance.ErrRefused) || ctx.Err() != nil {
		return "", err
	}
	return s.answer(radiance.WithPreset(ctx, p), a, m, messages)
}

// sightless is messages as m can read them: without their images where it reads none.
func sightless(m radiance.Model, messages []radiance.ChatMessage) []radiance.ChatMessage {
	if m.Capabilities.ImageInput {
		return messages
	}
	messages = slices.Clone(messages)
	for i := range messages {
		messages[i].Images = nil
	}
	return messages
}

// answer has m answer a writer's messages. A Radiance model that isn't loaded, is slow to begin or
// fails gives way to the cloud (spare), and is waited for only while the cloud is out or there is
// none, or where the account chose it, up to radiance.LoadLimit. Studio's text model answers when m is the account's own writer and is out.
func (s *Service) answer(ctx context.Context, a store.Account, m radiance.Model, messages []radiance.ChatMessage) (string, error) {
	ctx, done := radiance.WithCall(ctx)
	defer done()
	own := s.OwnWriter(ctx, a)
	chosen := own.ID == m.ID && own.Why == store.ReasonAccount && m.State != "failed"
	for tried := ""; ; {
		other, why := s.spare(ctx, a, m)
		if other.ID == "" || other.ID == tried {
			break
		}
		if tried == "" {
			first := leave
			if chosen {
				first = patient
			}
			reply, err := s.replyOf(ctx, m, messages, first)
			if err == nil || errors.Is(err, radiance.ErrRefused) || ctx.Err() != nil {
				return reply, err
			}
			slog.Info("A Radiance text model isn't ready; the cloud writes", "job", radiance.Job(ctx), "model", m.ID, "error", err)
		}
		tried = other.ID
		reply, err := s.replyOf(radiance.Because(presetFor(ctx, other), other.ID, why), other, sightless(other, messages), wait)
		if err == nil || ctx.Err() != nil || !s.Assistant.Rest(other.ID, err) {
			return reply, err
		}
	}
	reply, err := s.replyOf(ctx, m, messages, wait)
	if errors.Is(err, radiance.ErrRefused) || !s.OwnWriterOut(ctx, a, m.ID, err) {
		return reply, err
	}
	usual, uerr := s.TextModel(ctx, a, "")
	if uerr == nil && s.modelID(ctx, a, usual) == m.ID {
		// The account chose it itself, so Studio's stands in.
		usual, uerr = tools.StudioText(ctx, s.Services, a)
	}
	if uerr != nil || usual == "" || s.modelID(ctx, a, usual) == m.ID {
		return reply, err
	}
	slog.Warn("The account's own text model is out; the usual one writes", "model", m.ID, "error", err)
	if m, uerr = s.Model(ctx, a, usual); uerr != nil {
		return "", uerr
	}
	return s.replyOf(radiance.Because(presetFor(ctx, m), m.ID, store.ReasonDefault), m, messages, wait)
}

// presetFor is ctx for a call to m in another's place, set up as the preset that chose m, if one did.
func presetFor(ctx context.Context, m radiance.Model) context.Context {
	if m.Preset == nil {
		return ctx
	}
	return radiance.WithPreset(ctx, m.Preset)
}

// patience is how long an answer waits on a Radiance model: leave gives up on one that has to load or
// is slow to begin, patient waits out a load, and wait does too, without limit in the background.
type patience int

const (
	leave patience = iota
	patient
	wait
)

// replyOf is m's own answer, a refusal as radiance.ErrRefused.
func (s *Service) replyOf(ctx context.Context, m radiance.Model, messages []radiance.ChatMessage, waits patience) (string, error) {
	limit := radiance.LoadLimit
	switch {
	case radiance.CloudModel(m.ID):
		limit = radiance.CloudWait
	case waits == leave:
		limit = radiance.LocalWait
	case waits == wait && radiance.InBackground(ctx):
		limit = 0
	}
	reply, err := radiance.Begin(radiance.Fit(ctx, m), m, limit, waits == leave, func(ctx context.Context) (radiance.ChatMessage, error) {
		return s.Chat(ctx, m.ID, messages, nil, nil)
	})
	if radiance.Declined(radiance.WithoutThinking(reply.Content), err) {
		return "", radiance.ErrRefused
	}
	return reply.Content, err
}

// card is the chat model id, or only its ID where the account isn't granted it: a fallback model
// still writes, unfitted.
func (s *Service) card(ctx context.Context, a store.Account, id string) radiance.Model {
	if store.IsPreset(id) {
		// The account's text model may be a preset, whose fallback writes while its own model can't.
		if own := s.OwnWriter(ctx, a); own.Named() == id {
			return own
		}
	}
	m, err := s.Model(ctx, a, id)
	if err != nil && m.Preset != nil {
		return radiance.Model{ID: m.Preset.Model, Preset: m.Preset}
	}
	if err != nil {
		return radiance.Model{ID: id}
	}
	return m
}

// WriteAs has the chat model id answer a writer's messages in a JSON object, read into T and
// checked by check (radiance.Write).
func WriteAs[T any](ctx context.Context, s *Service, a store.Account, id string, messages []radiance.ChatMessage, check func(*T) string) (T, error) {
	m := s.card(ctx, a, id)
	return radiance.Write(ctx, messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.reply(ctx, a, m, messages)
	}, check)
}

// LocalModel is the Radiance model, or the preset that chose it by its ID, that writes while the cloud assistant model is out, preferring
// the person's: a resident chat model, or a Radiance away model when it fits in free memory or
// no request is running that loading it could hold up.
func (s *Service) LocalModel(ctx context.Context, a store.Account, preferred string) (string, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return "", err
	}
	ctx = radiance.WithAccount(ctx, a)
	if model, ok := s.Assistant.Local(ctx, models, preferred, false); ok {
		return s.Assistant.Named(ctx, model), nil
	}
	model, ok := s.Assistant.Local(ctx, models, preferred, true)
	if !ok {
		return "", ErrUnavailable
	}
	// Loading it into free memory holds nothing up; otherwise it waits until nothing runs.
	fleet, err := s.Radiance.FleetLoad(ctx)
	if err != nil || !fleet.Fits(model) && slices.ContainsFunc(fleet.Models, func(m radiance.FleetModel) bool { return !m.Adapter && m.InFlight > 0 }) {
		return "", ErrUnavailable
	}
	return s.Assistant.Named(ctx, model), nil
}

func Written(a store.Account, instruction, text string) []radiance.ChatMessage {
	return []radiance.ChatMessage{{Role: "system", Content: instruction + "\n" + prompts.Lines(prompts.Content(a.Access.Features["uncensoredModels"]), prompts.AmericanEnglish)}, {Role: "user", Content: text}}
}

// Generation returns what Studio can send to a Radiance generation model the account may use.
func (s *Service) Generation(ctx context.Context, models []radiance.Model, id string) (queue.Capabilities, error) {
	c, ok, err := library.Generation(ctx, s.Store, s.Cloud, models, id)
	if err == nil && !ok {
		err = ErrGeneration
	}
	return c, err
}

// loraPicks are a reply's usable LoRAs: up to three of the candidates, each once, at the strength
// its Library record gives, else the reply's, or full where that is outside what it takes.
func loraPicks(candidates []string, reply []LoraPick, known func(name string) library.LoRA) []LoraPick {
	picks := []LoraPick{}
	for _, pick := range reply {
		if !slices.Contains(candidates, pick.Name) || slices.ContainsFunc(picks, func(p LoraPick) bool { return p.Name == pick.Name }) {
			continue
		}
		l := known(pick.Name)
		if _, high := l.Range(); pick.Strength <= 0 || pick.Strength > high {
			pick.Strength = min(1, high)
		}
		pick.Strength = cmp.Or(l.Strength, pick.Strength)
		picks = append(picks, pick)
		if len(picks) == 3 {
			break
		}
	}
	return picks
}

func (s *Service) suggestLoRAs(ctx context.Context, a store.Account, input Input) (Draft, error) {
	if !a.Access.Features["loras"] {
		return Draft{}, store.FeatureError("loras")
	}
	available, err := s.Radiance.LoRANames(ctx, input.GenerationModel)
	if err != nil {
		return Draft{}, err
	}
	k, err := library.LoadLoRAs(ctx, s.Store)
	if err != nil {
		return Draft{}, err
	}
	restricted, err := library.Unoffered(ctx, s.Store, a)
	if err != nil {
		return Draft{}, err
	}
	available = slices.DeleteFunc(available, func(name string) bool { return restricted[name] })
	names := []string{}
	type candidate struct {
		Name        string   `json:"name"`
		Role        string   `json:"role"`
		Description string   `json:"description,omitempty"`
		Triggers    []string `json:"triggers,omitempty"`
	}
	var listed []candidate
	for _, name := range available {
		lora := k.Of(name)
		// An edit LoRA suits only a draft that edits its reference.
		if lora.Role != library.RoleEdit || len(input.ReferenceIDs) > 0 {
			triggers := lora.Triggers()
			listed = append(listed, candidate{Name: name, Role: string(lora.Role), Description: MenuText(lora.Description, 200),
				Triggers: triggers[:min(5, len(triggers))]})
		}
	}
	// The writer reads 200 at most: of a larger catalogue, those sharing most words with the prompt.
	if len(listed) > 200 {
		words := strings.Fields(strings.ToLower(input.Prompt))
		shared := func(c candidate) int {
			text, n := strings.ToLower(c.Name+" "+c.Description+" "+strings.Join(c.Triggers, " ")), 0
			for _, word := range words {
				if len(word) > 3 && strings.Contains(text, strings.Trim(word, ".,;:!?")) {
					n++
				}
			}
			return n
		}
		slices.SortStableFunc(listed, func(x, y candidate) int { return shared(y) - shared(x) })
		listed = listed[:200]
	}
	for _, c := range listed {
		names = append(names, c.Name)
	}
	if len(names) == 0 {
		return Draft{}, nil
	}
	candidates, _ := json.Marshal(listed)
	loraInstruction := prompts.Lines(`You choose LoRAs (style and subject adapters) for the model `+input.GenerationModel+`.
From the candidates only, pick at most three that clearly help the prompt, best first, at strengths from 0.6 to 1; none is fine. Give each a short reason in Australian English.`,
		prompts.JSON(`{"loras": [{"name": "<name>", "strength": 0.8, "reason": "<short reason>"}]}`), prompts.Data("the candidates"),
		"Candidates: "+string(candidates))
	if input.Context != "" {
		loraInstruction += itemContextLead + input.Context
	}
	picked, err := WriteAs(ctx, s, a, input.Model, []radiance.ChatMessage{{Role: "system", Content: loraInstruction}, {Role: "user", Content: input.Prompt}}, func(*struct{ LoRAs []LoraPick }) string { return "" })
	if err != nil {
		return Draft{}, err
	}
	draft := Draft{LoRAs: loraPicks(names, picked.LoRAs, k.Of)}
	var chosen []string
	for i, pick := range draft.LoRAs {
		draft.LoRAs[i].Title = k.Name(pick.Name)
		chosen = append(chosen, pick.Name)
	}
	kept, err := library.Combination(ctx, s.Store, s.Radiance, chosen, input.Prompt, input.GenerationModel)
	draft.LoRAs = slices.DeleteFunc(draft.LoRAs, func(p LoraPick) bool { return !slices.Contains(kept, p.Name) })
	return draft, err
}

// actionGuides say what each change action does, for the writer choosing one, by the kind of the
// generation model the change runs on.
var actionGuides = map[ChangeAction]func(kind string) string{
	ActionEdit: func(kind string) string {
		if kind == "video" {
			return "edit: the video model remakes the clip it is given with the change and keeps its motion and everything else as it is; the best choice for changes to how it looks (clothing, light, colors, weather, style)."
		}
		return "edit: an editing model changes the image itself and keeps everything else as it is; the best choice for local changes (face, expression, hair, clothing, light, colors, weather, small additions or removals)."
	},
	ActionRecreate: func(kind string) string {
		return "recreate: make the " + kind + " again from the changed prompt with the same seed and settings, for changes to the composition, framing, pose, subject or style that an edit can't make."
	},
	ActionAnimate: func(kind string) string {
		if kind == "video" {
			return "animate: make the video again from a rewritten motion prompt (motion, camera, action, sound)."
		}
		return "animate: turn the image into a short video; the prompt describes its motion, camera and action, not the still picture."
	},
}

// vary writes distinct prompts from one, varying what the change names or, without one, whatever suits it.
func (s *Service) vary(ctx context.Context, a store.Account, input Input, models []radiance.Model, capabilities queue.Capabilities) (Draft, error) {
	change, n := cmp.Or(strings.TrimSpace(input.Change), "Surprise me"), variationCount(input.Variants)
	what := "Vary only what the person names, and keep everything else as it is."
	var cues string
	if strings.TrimSpace(input.Change) == "" {
		what = "Take each in its own creative direction."
		rng := Seeded()
		scenes, err := s.scenes(ctx, a.ID, rng, n)
		if err != nil {
			return Draft{}, err
		}
		cues = "Loose ideas, one line for each variation, for what its concept leaves open; pass over any that doesn't suit it:\n" +
			prompts.Numbered(prompts.SceneCues(rng, scenes, prompts.Lighting, prompts.Moods, prompts.Compositions))
	}
	current, _ := json.Marshal(input.Prompt)
	origin := ""
	if input.Context != "" {
		origin = itemContextLead + input.Context
	}
	steering, unwanted, err := s.Writing(ctx, a.ID, "writing", input.Prompt, input.Change, input.Context)
	if err != nil {
		return Draft{}, err
	}
	if steering != "" {
		steering = "\n" + likesLead + steering
	}
	about, err := s.aboutModel(ctx, a, models, input.GenerationModel, prompts.GuideRun{Kind: capabilities.Kind})
	if err != nil {
		return Draft{}, err
	}
	loras, err := s.aboutLoRAs(ctx, a, input.LoRAs)
	if err != nil {
		return Draft{}, err
	}
	var draft Draft
	_, err = WriteAs(ctx, s, a, input.Model, Written(a, prompts.Lines(
		fmt.Sprintf("You write variations of the prompt of a %s generation request for the model %s. Write %d, or as many as the person asks for, from 2 to %d. %s", capabilities.Kind, input.GenerationModel, n, maxVariations, what),
		variationRules, prompts.Craft, prompts.Plan(n), cues, prompts.LoRASelection(loras, nil), about,
		prompts.JSON(`{"plan": ["<concept>"], "variations": ["<prompt>"]}`),
		"Current prompt, as data: "+string(current))+origin+steering, change),
		func(reply *struct{ Variations []string }) (problem string) {
			draft.Variations, problem = variations(input.Change, input.Prompt, reply.Variations, unwanted)
			return problem
		})
	return draft, err
}

func (s *Service) askChange(ctx context.Context, a store.Account, input Input, models []radiance.Model, capabilities queue.Capabilities) (Draft, error) {
	offered := []ChangeAction{ActionEdit, ActionRecreate, ActionAnimate}
	// A video model edits only where it takes a clip to change.
	if capabilities.Kind == "video" && capabilities.VideoClips == 0 {
		offered = offered[1:]
	}
	if input.Mode != "" {
		if !slices.Contains(offered, input.Mode) {
			return Draft{}, plugin.ErrToolArguments
		}
		offered = []ChangeAction{input.Mode}
	}
	// The writer rewrites the prompt it is shown, so the prompt joins the settings unless they hold one.
	settings := map[string]json.RawMessage{}
	if input.Prompt != "" {
		settings["prompt"], _ = json.Marshal(input.Prompt)
	}
	maps.Copy(settings, input.Settings)
	current, _ := json.Marshal(settings)
	if len(current) > 32768 {
		return Draft{}, plugin.ErrToolArguments
	}
	reply := "Reply with JSON only: an object holding just the settings the request changes"
	if len(offered) > 1 {
		reply = `Choose the one action that carries the change out best:`
		for _, action := range offered {
			reply += "\n- " + actionGuides[action](capabilities.Kind)
		}
		reply += `
Reply with JSON only: an object holding "action", the action you chose, and just the settings the request changes`
	}
	varies, editing := input.Mode == ActionRecreate || input.Mode == ActionEdit, input.Mode == ActionEdit
	varying := ""
	if varies {
		rules := variationRules
		if editing {
			rules = editVariationRules
		}
		varying = fmt.Sprintf(`
Only when the person specifies several distinct changes/prompts (such as a list of options or separate lines) or asks to vary, randomize or try several options of something ("vary outfits", "random hairstyles", "different backgrounds", "try 3 lighting moods", "mix up poses"), reply with "variations" in place of "prompt": a list of %d prompts, or as many as they specify, from 2 to %d. Carry out each specified option or vary only what they name. %s For any single change, return the single "prompt" and no "variations".`, variationCount(input.Variants), maxVariations, rules)
	}
	draft := Draft{Action: offered[0]}
	form := prompts.Lines(`When the change is to what the `+capabilities.Kind+` shows, return "prompt": the whole prompt rewritten with the change applied.`,
		prompts.InPlace, prompts.Craft)
	open := input.template.Open()
	switch {
	case editing:
		form = prompts.Lines(`Return "prompt": the instruction for the edit.`, prompts.Edit)
	case open:
		// In place, it could only touch up the words already there.
		form = prompts.Lines(`Return "prompt": the whole prompt, written again with the change carried through all of it, as full and detailed as this model's guide asks. Keep every subject and quoted text, and whatever else the change leaves alone.`, prompts.Craft)
	}
	// The change is the person's: their words, or the template they picked, but for what it draws.
	own := []string{input.Prompt, input.Context, input.Change}
	if input.template.ID != "" {
		own[2] = input.template.Instruction
	}
	if open {
		// Its words name nothing the person asked for, so Never keeps covering them.
		own[2] = ""
	}
	combined := s.sourceContext(ctx, a.ID, input)
	var visionImages []string
	if input.MediaID > 0 {
		if item, err := s.Store.Media(ctx, a.ID, input.MediaID); err == nil {
			if !editing && !open && item.Model != "" && !slices.Equal(radiance.Kin(models, item.Model), radiance.Kin(models, input.GenerationModel)) {
				form = prompts.Lines(`Return "prompt": the whole prompt.`, prompts.NewForm, prompts.Craft)
			}
			if !editing && item.Action == string(ActionEdit) {
				// An edit's prompt says only what changed, so the picture before it says the rest.
				form += "\nThe current prompt is only the instruction for an edit. Write the complete prompt of the finished picture from it, what the picture shows and what it was made from, rather than an instruction."
				if item.ParentID != nil {
					if parent, err := s.Store.Media(ctx, a.ID, *item.ParentID); err == nil && parent.Prompt != "" {
						combined = strings.TrimSpace(combined + "\nPrompt of the picture before the edit: " + parent.Prompt)
						own = append(own, parent.Prompt)
					}
				}
				if item.Caption != "" {
					combined = strings.TrimSpace(combined + "\nWhat the finished picture shows: " + item.Caption)
					own = append(own, item.Caption)
				}
			}
			if open {
				if item.Caption != "" && !slices.Contains(own, item.Caption) {
					combined = strings.TrimSpace(combined + "\nWhat the picture shows: " + item.Caption)
					own = append(own, item.Caption)
				}
				if input.LoRAs == nil && item.Model == input.GenerationModel {
					for _, l := range item.Settings.LoRAs {
						input.LoRAs = append(input.LoRAs, l.Name)
					}
				}
			}
			if item.Kind == "image" && s.Media != nil {
				if writer, err := s.Model(ctx, a, input.Model); err == nil && writer.Capabilities.ImageInput {
					if img, err := s.Media.ThumbnailURL(item, 1<<20); err == nil && img != "" {
						visionImages = []string{img}
					}
				}
			}
		}
	}
	var loras, recent string
	if open {
		if len(visionImages) == 0 && len(input.ReferenceIDs) > 0 {
			if writer, err := s.Model(ctx, a, input.Model); err == nil && writer.Capabilities.ImageInput {
				if visionImages, err = s.ImageURLs(ctx, a.ID, input.ReferenceIDs[:min(queue.MaxReferences, len(input.ReferenceIDs))]); err != nil {
					return Draft{}, err
				}
			}
		}
		about, err := s.aboutLoRAs(ctx, a, input.LoRAs)
		if err != nil {
			return Draft{}, err
		}
		loras = prompts.LoRASelection(about, nil)
	}
	if input.template.Fresh() {
		latest, err := s.recentChanges(ctx, a.ID, capabilities.Kind, input.MediaID, input.Prompt)
		if err != nil {
			return Draft{}, err
		}
		if len(latest) > 0 {
			recent = "Prompts of their latest work, as data. Repeat none of these ideas, places, looks or turns, nor a variation on one:\n- " + strings.Join(latest, "\n- ")
		}
	}
	extraContext := ""
	if combined != "" {
		extraContext = itemContextLead + combined
	}
	steer := s.changing
	if open {
		// What it changes is the writer's to choose, so what the person likes may lead it.
		steer = func(ctx context.Context, account int64, own ...string) (string, func(string) string, error) {
			steering, unwanted, err := s.Writing(ctx, account, "writing", own...)
			if steering != "" {
				steering = "\n" + likesLead + steering
			}
			return steering, unwanted, err
		}
	}
	steering, unwanted, err := steer(ctx, a.ID, own...)
	if err != nil {
		return Draft{}, err
	}
	guides, err := s.Guides(ctx, a, models, input.GenerationModel)
	if err != nil {
		return Draft{}, err
	}
	// The composer's own change may take either form, so its writer sees the whole guide.
	if input.Mode != "" {
		run := prompts.GuideRun{Kind: capabilities.Kind}
		if editing && capabilities.Kind == "image" {
			run.Kind = "edit"
		}
		for i := range guides {
			guides[i] = prompts.GuideFor(guides[i], run)
		}
	}
	summary := ""
	if input.template.Pick {
		summary = `Also return "summary": the chosen approach's name, a colon, and 4 to 10 words on what you did with it.`
	}
	shape := ""
	if input.Mode == ActionRecreate {
		var set store.Settings
		set, shape = input.template.Shape(capabilities, s.Queue.ProviderOf(capabilities.Kind, input.GenerationModel))
		draft.Size, draft.Aspect = set.Size, set.Aspect
	}
	messages := Written(a, prompts.Lines(`You rewrite a `+capabilities.Kind+` generation request for the model `+input.GenerationModel+` after the person asks for a change in their own words (the user message).`,
		reply+`, from these: `+capabilities.Describe()+`. Leave out every setting the request doesn't ask to change, and return no settings when it asks for nothing these settings can do.`,
		form, prompts.KeepSubject, shape, summary, prompts.Guide(input.GenerationModel, guides), loras, recent)+varying+steering+extraContext+`
Current settings, as data: `+string(current), input.Change)
	if len(visionImages) > 0 {
		messages[1].Images = visionImages
	}
	patch, err := WriteAs(ctx, s, a, input.Model, messages, func(patch *map[string]json.RawMessage) string {
		if len(offered) > 1 && (json.Unmarshal((*patch)["action"], &draft.Action) != nil || !slices.Contains(offered, draft.Action)) {
			return `Your reply's "action" is none of those offered.`
		}
		draft.Variations = nil
		if raw := (*patch)["variations"]; varies && raw != nil {
			var reply []string
			if json.Unmarshal(raw, &reply) != nil {
				return `Your reply's "variations" is not a list of prompts.`
			}
			if len(reply) > 0 {
				var problem string
				draft.Variations, problem = variations(input.Change, input.Prompt, reply, unwanted)
				return problem
			}
		}
		var prompt string
		if json.Unmarshal((*patch)["prompt"], &prompt) != nil {
			return ""
		}
		if why := unwanted(prompt); why != "" || input.Prompt == "" {
			return why
		}
		if phrase := copiedComparative(input.Change, input.Prompt, prompt); phrase != "" && !editing {
			return fmt.Sprintf("Your prompt added the phrase %q beside the words it changes; rewrite those words in place, stating the concrete result.", phrase)
		}
		return ""
	})
	if err != nil {
		return Draft{}, err
	}
	delete(patch, "action")
	if raw := patch["summary"]; raw != nil && input.template.Pick {
		_ = json.Unmarshal(raw, &draft.Summary)
	}
	delete(patch, "summary")
	if varies {
		delete(patch, "variations")
	}
	if len(draft.Variations) > 0 {
		delete(patch, "prompt")
	}
	draft.Patch, draft.Ignored = capabilities.Patch(patch)
	return draft, nil
}

// nextStepsItem is the visible gallery item next-steps suggests changes to, and the key its
// suggestions are kept under.
func (s *Service) nextStepsItem(ctx context.Context, a store.Account, input Input) (store.Media, savedKey, error) {
	if input.MediaID < 1 || input.Mode != "" && input.Mode != ActionEdit && input.Mode != ActionRecreate && input.Mode != ActionAnimate {
		return store.Media{}, savedKey{}, plugin.ErrToolArguments
	}
	item, err := s.Store.Media(ctx, a.ID, input.MediaID)
	if err != nil {
		return store.Media{}, savedKey{}, err
	}
	// A Dream result stays hidden until it is judged, yet its menus are open on the deck.
	if item.Hidden && item.Origin != "dream" || item.Kind != "image" && item.Kind != "video" {
		return store.Media{}, savedKey{}, sql.ErrNoRows
	}
	if item.Kind == "video" && input.Mode != "" {
		return store.Media{}, savedKey{}, plugin.ErrToolArguments
	}
	return item, savedKey{account: a.ID, media: item.ID, mode: input.Mode}, nil
}

// nextSteps writes fresh next steps for a gallery item. They are written apart from the caller, so
// one that leaves only stops waiting: the item still gets them, and its viewers their event.
func (s *Service) nextSteps(ctx context.Context, a store.Account, input Input) (Draft, error) {
	item, key, err := s.nextStepsItem(ctx, a, input)
	if err != nil {
		return Draft{}, err
	}
	key.context = strings.TrimSpace(input.Context)
	type outcome struct {
		draft Draft
		err   error
	}
	done := make(chan outcome, 1)
	s.mu.Lock()
	if s.stopping || s.Context.Err() != nil {
		s.mu.Unlock()
		return Draft{}, ErrStopping
	}
	gen := s.saved.restart(key)
	s.wg.Go(func() {
		// The caller's values, such as who may use which models, still apply; its end doesn't.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), nextStepsBudget)
		defer cancel()
		defer context.AfterFunc(s.Context, cancel)()
		draft, err := s.writeNextSteps(ctx, a, item, key, gen, input.Model, false)
		// The menu keeps what it held when a refresh fails, unless one opened meanwhile to wait for it.
		if latest, wanted := s.saved.finish(key, gen); latest && (err == nil || wanted) {
			s.tellNextSteps(a, item, key, draft, err)
		}
		done <- outcome{draft, err}
	})
	s.mu.Unlock()
	select {
	case out := <-done:
		return out.draft, out.err
	case <-ctx.Done():
		return Draft{}, ctx.Err()
	}
}

// writeNextSteps suggests changes to an item or, for an image's animate mode, what animating it
// could show, and keeps them for the viewer's menus. When cloudOnly is true (speculative preload),
// it will not fall back onto a local Radiance chat model.
func (s *Service) writeNextSteps(ctx context.Context, a store.Account, item store.Media, key savedKey, gen uint64, model string, cloudOnly bool) (Draft, error) {
	ctx, done := radiance.WithCall(radiance.WithJob(s.WriteFor(ctx, a), "next-steps"))
	defer done()
	combinedContext := s.combineContext(ctx, a.ID, item, key.context)
	steering, unwanted, err := s.Writing(ctx, a.ID, "suggestions", item.Prompt, combinedContext)
	if err != nil {
		return Draft{}, err
	}
	prompt := []rune(strings.TrimSpace(item.Prompt))
	text := string(prompt[:min(16384, len(prompt))])
	if text == "" {
		text = "(none recorded: work from what it shows)"
	}
	var image string
	if item.Kind == "image" && s.Media != nil {
		image, _ = s.Media.ThumbnailURL(item, 1<<20)
	}
	local := sync.OnceValues(func() (string, error) { return s.LocalModel(ctx, a, model) })
	// On refresh, move away from what the menus last offered.
	s.recall(ctx, key)
	before, _ := s.saved.get(key)
	labels := func(list []NextStep) []string {
		out := make([]string, len(list))
		for i, step := range list {
			out[i] = step.Label
		}
		return out
	}
	offered, drawn := before.Steps, ""
	var motion *motionAsk
	if key.mode == ActionAnimate {
		motion = s.motionAsk(ctx, a, key)
		offered = motion.shown
	} else if item.Kind == "image" {
		drawn = directions(Seeded(), key.mode)
	}
	build := func(seeing bool) string {
		return nextStepsInstruction(item, key.mode, motion, seeing, combinedContext) + drawn + prompts.Offered(labels(offered)) + steering
	}
	list, err := s.suggestNext(ctx, a, local, build, unwanted, text, image, motion, cloudOnly)
	if err != nil {
		return Draft{}, err
	}
	var draft Draft
	if motion != nil {
		draft.Motion = list
	} else {
		draft.Steps = list
	}
	s.keep(ctx, key, draft, gen, steadyContext(combinedContext))
	return draft, nil
}

// suggestNext asks the assistant model for one menu's next steps: motion ideas, asked for once more
// when a slot is left unfilled, or changes where motion is nil. When an image is available it prefers a
// vision-capable model so suggestions follow what actually rendered. While the cloud model is out,
// or when its replies are unusable, local's Radiance model writes them unless cloudOnly is true.
func (s *Service) suggestNext(ctx context.Context, a store.Account, local func() (string, error), instruction func(seeing bool) string, unwanted func(string) string, text, image string, motion *motionAsk, cloudOnly bool) ([]NextStep, error) {
	var list []NextStep
	var ideas []motionIdea
	asked := false
	check := func(parsed *struct {
		Steps  []NextStep
		Motion []motionIdea
	}) string {
		if motion != nil {
			var used []string
			ideas = append(ideas, slices.DeleteFunc(parsed.Motion, func(i motionIdea) bool { return unwanted(i.step().Request) != "" })...)
			if list, used = motion.keep(ideas); len(list) < motionIdeasCount && !asked {
				asked = true
				return motion.more(used)
			}
		} else {
			list = steps(parsed.Steps, unwanted)
			list = list[:min(nextStepsCount, len(list))]
		}
		if len(list) == 0 {
			return "Your reply held no usable ideas."
		}
		return ""
	}
	var err error
	if image != "" {
		messages := Written(a, instruction(true), text)
		messages[1].Images = []string{image}
		_, err = radiance.Write(ctx, messages, s.askCloudVision, check)
	}
	if image == "" || errors.Is(err, ErrCloudOut) && len(list) == 0 {
		_, err = radiance.Write(ctx, Written(a, instruction(false), text), s.AskCloud, check)
	}
	switch {
	case err == nil || len(list) > 0:
		// The ideas a first reply held stand when asking for more fails.
		return list, nil
	case cloudOnly && !s.away(ctx):
		return nil, err
	case errors.Is(err, radiance.ErrRefused):
		return nil, err
	case errors.Is(err, ErrReply):
		slog.Warn("The cloud assistant model's next steps were unusable; a Radiance chat model writes them", "model", s.Assistant.Model)
	case !errors.Is(err, ErrCloudOut):
		return nil, err
	}
	model, err := local()
	if err != nil {
		return nil, err
	}
	seeing := false
	if image != "" {
		if m, mErr := s.Model(ctx, a, model); mErr == nil && m.Capabilities.ImageInput {
			seeing = true
		}
	}
	messages := Written(a, instruction(seeing), text)
	if seeing {
		messages[1].Images = []string{image}
	}
	if _, err = WriteAs(ctx, s, a, model, messages, check); len(list) > 0 {
		return list, nil
	}
	return nil, err
}

// away says the call's assistant model is the away one, which preloads may load and write with.
func (s *Service) away(ctx context.Context) bool {
	_, away := s.Assistant.For(ctx)
	return away
}

// ErrCloudOut is a cloud assistant model that is out or not set, so a Radiance model writes.
var ErrCloudOut = errors.New("the cloud assistant model is out")

// AskCloud answers a writer's messages with the cloud assistant model; ErrCloudOut while it is out.
func (s *Service) AskCloud(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	reply, ok, err := s.Assistant.AskCloud(ctx, messages)
	if err == nil && !ok {
		err = ErrCloudOut
	}
	return reply, err
}

// askCloudVision answers a writer's messages with the cloud vision model; ErrCloudOut when unset or out.
func (s *Service) askCloudVision(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	reply, ok, err := s.Assistant.AskVision(ctx, messages)
	if err == nil && !ok {
		err = ErrCloudOut
	}
	return reply, err
}

type NextStepsQuery struct {
	Context     string `json:"-" query:"context"`
	Mode        string `json:"-" query:"mode"`
	Speculative string `json:"-" query:"speculative"`
}

// NextStepsAnswer is an item's saved next steps, or that they are being written or were skipped.
type NextStepsAnswer struct{}

func (NextStepsAnswer) TypeScript() string { return "AssistantDraft | { status: string }" }

// ServeNextSteps answers the viewer's menus for an item with its saved next steps. Without them it
// starts writing them and answers 202 at once, and a "next-steps" event brings them, so the viewer
// can ask ahead as it opens the item without waiting on the model. A speculative ask, made as an
// item merely shows, uses only the cloud assistant, so swiping never loads a Radiance chat model.
func (s *Service) ServeNextSteps(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	if !a.Access.Features["promptAssistant"] {
		respond(w, store.FeatureError("promptAssistant"))
		return
	}
	extraContext := strings.TrimSpace(r.URL.Query().Get("context"))
	if len(extraContext) > 2000 {
		respond(w, plugin.ErrToolArguments)
		return
	}
	item, key, err := s.nextStepsItem(r.Context(), a, Input{MediaID: id, Mode: ChangeAction(r.URL.Query().Get("mode"))})
	if !respond(w, err) {
		return
	}
	key.context = extraContext
	s.recall(r.Context(), key)
	if draft, ok := s.saved.current(key, func() uint64 { return steadyContext(s.combineContext(r.Context(), a.ID, item, key.context)) }); ok {
		plugin.JSON(w, 200, draft)
		return
	}
	speculative := r.URL.Query().Get("speculative") != ""
	out := s.Assistant.CloudOut(s.WriteFor(r.Context(), a))
	if speculative && out {
		plugin.JSON(w, 202, map[string]string{"status": "skipped"})
		return
	}
	if out {
		if _, err := s.LocalModel(r.Context(), a, ""); !respond(w, err) {
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		plugin.Problem(w, 503, "Studio is stopping")
		return
	}
	if gen, ok := s.saved.start(key); ok {
		s.wg.Go(func() { s.backgroundNextSteps(a, item, key, gen, speculative, false) })
	} else if !speculative {
		s.saved.want(key)
	}
	plugin.JSON(w, 202, map[string]string{"status": "writing"})
}

// nextStepsWritten is an item's next steps for a mode, or why Studio could not write them.
type nextStepsWritten struct {
	MediaID int64 `json:"mediaId"`
	// Mode is the mode the viewer asked with: "" when none narrows them.
	Mode    string     `json:"mode"`
	Context string     `json:"context,omitempty"`
	Steps   []NextStep `json:"steps,omitempty"`
	Motion  []NextStep `json:"motion,omitempty"`
	Error   string     `json:"error,omitempty"`
	// Retry says no model could write them yet, so asking again shortly may.
	Retry bool `json:"retry,omitempty"`
}

// backgroundNextSteps writes an item's next steps apart from the request that asked for them, and
// tells the account's viewers. Speculative preloads use cloudOnly and stay silent on failure,
// unless a menu asked meanwhile, which then has them written as any other ask would. Only
// post-job background warming sets WithBackground, so swiping the viewer never loads an away model.
func (s *Service) backgroundNextSteps(a store.Account, item store.Media, key savedKey, gen uint64, preload, background bool) {
	ctx, cancel := context.WithTimeout(s.Context, nextStepsBudget)
	if background {
		ctx = radiance.WithBackground(ctx)
	}
	draft, err := s.writeNextSteps(ctx, a, item, key, gen, "", preload)
	cancel()
	latest, wanted := s.saved.finish(key, gen)
	if preload && err != nil && wanted {
		if gen, ok := s.saved.start(key); ok {
			s.backgroundNextSteps(a, item, key, gen, false, false)
		}
		return
	}
	if !latest || (preload && err != nil) {
		return
	}
	s.tellNextSteps(a, item, key, draft, err)
}

// tellNextSteps brings the account's viewers an item's next steps, or why Studio could not write them.
func (s *Service) tellNextSteps(a store.Account, item store.Media, key savedKey, draft Draft, err error) {
	event := nextStepsWritten{MediaID: item.ID, Mode: string(key.mode), Context: key.context, Steps: draft.Steps, Motion: draft.Motion}
	switch {
	case errors.Is(err, ErrUnavailable):
		event.Error, event.Retry = err.Error(), true
	case err != nil:
		slog.Warn("Studio could not write next steps", "media", item.ID, "error", err)
		event.Error = "Studio could not write these suggestions"
	}
	nextStepsReady.Publish(s.Publish, a.ID, event)
}

// PreloadNextSteps warms the Animate menu's ideas for a new image, or the Recreate menu's for a
// new video, from Chat or the composer as soon as it is saved, using the cloud assistant with
// bounded concurrency so menus open immediately without competing with local generation models.
// Dream's cards warm as they reach the top of the deck instead.
func (s *Service) PreloadNextSteps(account int64, payload any) {
	item, ok := payload.(store.Media)
	if !ok || item.ID < 1 || (item.Kind != "image" && item.Kind != "video") || item.Hidden || item.Origin != "chat" && item.Origin != store.OriginComposer {
		return
	}
	if strings.TrimSpace(item.Prompt) == "" && strings.TrimSpace(item.Caption) == "" {
		return
	}
	// A preload writes with the cloud model, or the away model while nobody is here.
	writes := func() bool { return !s.Assistant.CloudOut(s.Context) || s.away(radiance.WithBackground(s.Context)) }
	if s.Assistant == nil || !writes() || s.Connected == nil || !s.Connected(account) {
		return
	}
	mode := ChangeAction("")
	if item.Kind == "image" {
		mode = ActionAnimate
	}
	s.mu.Lock()
	if s.stopping || s.Context.Err() != nil {
		s.mu.Unlock()
		return
	}
	// Non-blocking slot acquisition prevents large batches (e.g. 20 images) from queueing 20
	// speculative cloud vision calls while still warming single results immediately.
	select {
	case s.preloadSem <- struct{}{}:
	default:
		s.mu.Unlock()
		return
	}
	s.wg.Go(func() {
		defer func() { <-s.preloadSem }()
		a, err := s.Store.EnabledAccount(s.Context, account)
		if err != nil || !a.Access.Features["promptAssistant"] {
			return
		}
		key := savedKey{account: a.ID, media: item.ID, mode: mode}
		s.recall(s.Context, key)
		if _, ok := s.saved.get(key); ok {
			return
		}
		if !writes() {
			return
		}
		if gen, started := s.saved.start(key); started {
			s.backgroundNextSteps(a, item, key, gen, true, true)
		}
	})
	s.mu.Unlock()
}

func nextStepsInstruction(item store.Media, mode ChangeAction, motion *motionAsk, seeing bool, extraContext string) string {
	lead := "You suggest changes to a finished " + item.Kind + " a person made in a media studio, drawn from its details below, including what it shows and its tags, and its prompt (the user message)."
	if seeing {
		lead = "You suggest changes to the attached finished " + item.Kind + " a person made in a media studio. Ground every idea in what you actually see in the image—subject, pose, expression, clothing, props, setting, light, and style—using its details and prompt (the user message) as extra context."
	}
	parts := []string{lead}
	add := func(text string) { parts = append(parts, text) }
	// What every menu of an item shares comes first, so it stays cached from one to the next.
	details := []string{"Model: " + cmp.Or(item.Model, "unknown")}
	if item.Width > 0 && item.Height > 0 {
		details = append(details, fmt.Sprintf("Size: %d × %d", item.Width, item.Height))
	}
	if item.Title != "" {
		details = append(details, "Title: "+MenuText(item.Title, 160))
	}
	if item.Caption != "" {
		details = append(details, "What it shows: "+MenuText(item.Caption, 600))
	}
	if len(item.Tags) > 0 {
		details = append(details, "Tags: "+MenuText(strings.Join(item.Tags, ", "), 300))
	}
	add("The " + item.Kind + "'s details, as data:\n" + strings.Join(details, "\n"))
	if extraContext != "" {
		add(strings.TrimPrefix(itemContextLead, "\n") + extraContext)
	}
	switch {
	case motion != nil:
		// The motion ideas below are the whole reply.
	case item.Kind == "video":
		add("Suggest four genuinely contrasting ways to remake this clip—each shifting a different creative axis (physical action, story turn, camera perspective, natural character speech when two or more people are visibly in frame together, or surrounding atmosphere and light). Build each organically from what is already in the clip, preserving its emotional register rather than forcing cheerfulness or a theatrical energy, and keep the same people, outfits, and setting. Never suggest idle micro-motions on their own.")
	default:
		add("Suggest four distinct changes the person will want to click at once. Keep the subject's identity. " + specificChanges)
		switch mode {
		case ActionEdit:
			add("Every idea is an in-place edit of this exact image that preserves the viewpoint, framing, subject identity, and core setting. Tailor all four to what is visible in this picture and change four different things in it. Leave reframing and new locations to Recreate.")
		case ActionRecreate:
			add("Every idea is a fresh recreation keeping the recognizable subject while taking the picture somewhere distinctly different. Make the four differ in kind, not only in detail.")
		default:
			add("Mix grounded edits that keep the composition with fresh recreations that reimagine the scene, each tailored specifically to this picture.")
		}
	}
	format := `{"steps": [{"label": "<label>", "brief": "<short brief>", "request": "<the change>"}]}`
	if motion != nil {
		add(menuItems + "\n" + motion.instruction())
		format = `{"motion": [{"approach": "<kind>", "label": "<label>", "brief": "<short brief>", "beats": ["<what happens>", "<what that causes>"], "camera": "<camera move>"}]}`
	} else {
		add(menuItems + " Write each request as one sentence of 14 to 35 words naming what is done, with what, and what visibly changes; Studio writes the full prompt when the person chooses one.")
	}
	add("Reply with JSON only: " + format + ".")
	return strings.Join(parts, "\n")
}

// Guides are the instructions of a generation model's prompting guide, or else its family's.
func (s *Service) Guides(ctx context.Context, a store.Account, models []radiance.Model, model string) ([]string, error) {
	return library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, model))
}

// aboutModel is what a prompt writer is told of the model it writes for, as the Library has it: what
// it does best and the parts of its prompting guide that apply to run.
func (s *Service) aboutModel(ctx context.Context, a store.Account, models []radiance.Model, model string, run prompts.GuideRun) (string, error) {
	if model == "" {
		return "", nil
	}
	guides, err := s.Guides(ctx, a, models, model)
	if err != nil {
		return "", err
	}
	strengths, err := library.Strengths(ctx, s.Store, a, model)
	return prompts.Lines(prompts.Strengths(model, strengths), prompts.GuideIn(model, guides, run)), err
}

// known is the catalogue for looking up guides, or nil where Radiance doesn't answer: a guide found
// by the model's own ID alone still serves.
func (s *Service) known(ctx context.Context, a store.Account) []radiance.Model {
	if s.Radiance == nil {
		return nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Studio could not look up a model's family for its prompting guide", "error", err)
	}
	return models
}

func (s *Service) ServeAssist(ctx context.Context, a store.Account, in Input) (Draft, error) {
	ctx, writers := radiance.WithWriters(ctx)
	draft, err := s.Assist(ctx, a, in)
	draft.Writer = writers.Last()
	if err == nil && in.Action == "ask-change" {
		s.Heard(ctx, a.ID, "", in.Change)
	}
	return draft, err
}

// style finds a built-in style, or a Library one when Library is enabled.
func (s *Service) style(ctx context.Context, a store.Account, kind, id string) (library.Template, error) {
	return library.FindTemplate(ctx, s.Store, a, kind, id)
}

// storedStep is a next step as media_suggestions keeps it, with the kind its menu never shows.
type storedStep struct {
	NextStep
	Kind string `json:"kind,omitempty"`
}

func storeSteps(list []NextStep) string {
	out := make([]storedStep, len(list))
	for i, step := range list {
		out[i] = storedStep{step, step.kind}
	}
	data, _ := json.Marshal(out)
	return string(data)
}

func readSteps(data string) ([]NextStep, error) {
	var list []storedStep
	if err := json.Unmarshal([]byte(data), &list); err != nil {
		return nil, err
	}
	var out []NextStep
	for _, step := range list {
		step.NextStep.kind = step.Kind
		out = append(out, step.NextStep)
	}
	return out, nil
}

// recall brings the next steps saved with key's item back to memory, unless it holds them. Ones that
// can't be read are written again.
func (s *Service) recall(ctx context.Context, key savedKey) {
	if _, ok := s.saved.get(key); ok {
		return
	}
	var steps, motion string
	var from int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT steps_json, motion_json, context_hash FROM media_suggestions WHERE media_id=? AND account_id=? AND mode=? AND context=?",
			key.media, key.account, string(key.mode), key.context).Scan(&steps, &motion, &from)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	var draft Draft
	if err == nil {
		draft.Steps, err = readSteps(steps)
	}
	if err == nil {
		draft.Motion, err = readSteps(motion)
	}
	if err != nil {
		slog.Warn("Studio could not read an item's saved suggestions", "media", key.media, "error", err)
		return
	}
	s.saved.warm(key, draft, uint64(from))
}

// keep saves next steps in memory and with their item, unless newer ones are on their way or the item
// was deleted meanwhile. Written ones are still shown when they can't be saved.
func (s *Service) keep(ctx context.Context, key savedKey, draft Draft, gen, from uint64) {
	if !s.saved.put(key, draft, gen, from) {
		return
	}
	ctx = context.WithoutCancel(ctx)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A newer set may have been put, and even saved, since.
		if !s.saved.holds(key, gen) {
			return nil
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media_suggestions(media_id,account_id,mode,context,steps_json,motion_json,context_hash,updated_at)
			SELECT id,account_id,?3,?4,?5,?6,?7,?8 FROM media WHERE id=?1 AND account_id=?2
			ON CONFLICT(media_id,account_id,mode,context) DO UPDATE SET steps_json=excluded.steps_json, motion_json=excluded.motion_json,
				context_hash=excluded.context_hash, updated_at=excluded.updated_at`,
			key.media, key.account, string(key.mode), key.context, storeSteps(draft.Steps), storeSteps(draft.Motion), int64(from), time.Now().UnixMilli())
		return err
	}); err != nil {
		slog.Warn("Studio could not save an item's suggestions", "media", key.media, "error", err)
	}
}

// savedSteps holds each account's latest next steps per item, mode and context in memory for a day,
// in front of media_suggestions, which keeps them for as long as the item (recall, keep). It also
// tracks which are being written along with a monotonic generation so stale background writes
// cannot overwrite newer refreshes.
type savedSteps struct {
	mu      sync.Mutex
	seq     uint64
	items   map[savedKey]saved
	writing map[savedKey]uint64
	latest  map[savedKey]uint64
	// wanted are keys a menu asked for while a write was under way.
	wanted map[savedKey]bool
}

type savedKey struct {
	account, media int64
	mode           ChangeAction
	context        string
}

type saved struct {
	draft Draft
	// from is what the item's context was when they were written (steadyContext).
	from  uint64
	until time.Time
	// gen is the write that made them, 0 when they were read back from their item.
	gen uint64
}

// maxSavedSteps bounds each account's saved next steps, so one busy account can't evict another's.
const maxSavedSteps = 200

func (c *savedSteps) get(key savedKey) (Draft, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.items[key]
	return entry.draft, ok && time.Now().Before(entry.until)
}

// current is get, for next steps written from the item's context as it now stands.
func (c *savedSteps) current(key savedKey, from func() uint64) (Draft, bool) {
	draft, ok := c.get(key)
	if !ok {
		return draft, false
	}
	c.mu.Lock()
	was := c.items[key].from
	c.mu.Unlock()
	return draft, was == from()
}

// recentIdeas is how many motion ideas the account's menus lately held a new set keeps clear of.
const recentIdeas = 60

// ideas are the motion ideas the account's menus lately held: those of key's item first, then the
// newest.
func (c *savedSteps) ideas(key savedKey) []NextStep {
	c.mu.Lock()
	defer c.mu.Unlock()
	var keys []savedKey
	for k, entry := range c.items {
		if k.account == key.account && len(entry.draft.Motion) > 0 {
			keys = append(keys, k)
		}
	}
	slices.SortFunc(keys, func(a, b savedKey) int {
		if (a.media == key.media) != (b.media == key.media) {
			if a.media == key.media {
				return -1
			}
			return 1
		}
		return c.items[b].until.Compare(c.items[a].until)
	})
	var out []NextStep
	for _, k := range keys {
		out = append(out, c.items[k].draft.Motion...)
	}
	return out[:min(recentIdeas, len(out))]
}

// restart marks key's next steps as being written afresh, overtaking any write under way, whose
// outcome no longer counts, and returns the new write's generation. Menus waiting on the old write
// wait for the new one.
func (c *savedSteps) restart(key savedKey) uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writing[key] != 0 {
		c.await(key)
	}
	return c.begin(key)
}

// begin marks key as being written under a new generation. Its caller holds mu.
func (c *savedSteps) begin(key savedKey) uint64 {
	if c.writing == nil {
		c.writing = map[savedKey]uint64{}
	}
	if c.latest == nil {
		c.latest = map[savedKey]uint64{}
	}
	c.seq++
	c.writing[key] = c.seq
	c.latest[key] = c.seq
	return c.seq
}

// put holds next steps just written, and reports whether they were, as newer ones may be on their way.
func (c *savedSteps) put(key savedKey, draft Draft, gen, from uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.latest != nil && gen < c.latest[key] {
		return false
	}
	c.hold(key, saved{draft: draft, from: from, gen: gen})
	return true
}

// warm holds next steps read back from their item, unless a write put newer ones meanwhile.
func (c *savedSteps) warm(key savedKey, draft Draft, from uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.items[key]; !ok || !time.Now().Before(entry.until) {
		c.hold(key, saved{draft: draft, from: from})
	}
}

// holds reports whether gen's write is still the last put for key.
func (c *savedSteps) holds(key savedKey, gen uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.items[key]
	return !ok || entry.gen == gen
}

// hold makes room for key's next steps and holds them for a day. Its caller holds mu.
func (c *savedSteps) hold(key savedKey, entry saved) {
	if c.items == nil {
		c.items = map[savedKey]saved{}
	}
	now := time.Now()
	maps.DeleteFunc(c.items, func(_ savedKey, entry saved) bool { return now.After(entry.until) })
	for {
		var oldestKey savedKey
		var oldestTime time.Time
		count := 0
		for k, v := range c.items {
			if k.account != key.account {
				continue
			}
			if count++; oldestTime.IsZero() || v.until.Before(oldestTime) {
				oldestKey, oldestTime = k, v.until
			}
		}
		if count < maxSavedSteps {
			break
		}
		delete(c.items, oldestKey)
	}
	entry.until = now.Add(24 * time.Hour)
	c.items[key] = entry
	// A generation matters only while a write for its key may still land.
	maps.DeleteFunc(c.latest, func(k savedKey, _ uint64) bool {
		_, kept := c.items[k]
		return !kept && c.writing[k] == 0
	})
}

// start reports whether key's next steps were not being written, marks them so, and returns a
// generation number for stale-write detection.
func (c *savedSteps) start(key savedKey) (uint64, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writing[key] != 0 {
		return 0, false
	}
	return c.begin(key), true
}

// want marks key as asked for by a menu while it is being written.
func (c *savedSteps) want(key savedKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.await(key)
}

// await is want for a caller that holds mu.
func (c *savedSteps) await(key savedKey) {
	if c.wanted == nil {
		c.wanted = map[savedKey]bool{}
	}
	c.wanted[key] = true
}

// finish clears key's in-flight mark and reports whether gen is still the latest write for key,
// and whether a menu asked for it meanwhile, which an overtaken write leaves for the newer one.
func (c *savedSteps) finish(key savedKey, gen uint64) (latest, wanted bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writing[key] == gen {
		delete(c.writing, key)
		wanted = c.wanted[key]
		delete(c.wanted, key)
	}
	return c.latest == nil || gen >= c.latest[key], wanted
}
