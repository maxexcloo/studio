// Package rewriting changes a prompt: Enhance's levels and add-ons, a model's own form, a fix, a negative
// prompt, a change in the person's own words, variations, and a guide drafted for how a model takes its prompts.
//
// Callers look up what a writer should know (the model's guide and strengths, its LoRAs, the person's taste, the
// pictures) and hand it over as plain values; the words around them are here.
package rewriting

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Writer is the text model that writes, for the account that asked.
type Writer struct {
	Texts   choosing.Writers
	Account accounts.Account
	Model   string
}

// written asks w until check has nothing against its reply.
func written[T any](ctx context.Context, w Writer, messages []radiance.ChatMessage, check func(*T) string) (answer T, by string, err error) {
	return choosing.WriteAs(ctx, w.Texts, w.Account, w.Model, messages, check)
}

// Task is what is done to a prompt.
type Task int

const (
	Rewrite Task = iota
	// Adapt changes only a finished prompt's form, to what its model's guide asks.
	Adapt
	// Fix rewrites the words behind a problem in the prompt's result.
	Fix
	// Negative writes a negative prompt for it.
	Negative
)

// Level is how far a Rewrite goes.
type Level int

const (
	// Plain is a rewrite nobody chose a level for.
	Plain Level = iota
	// Off changes only what the add-ons' styles ask for.
	Off
	// Tidy adds nothing.
	Tidy
	// Styled is any other level.
	Styled
)

// rewriteTask is what Enhance asks of its writer, of one prompt or of several together.
const rewriteTask = "Rewrite the visual generation prompt so the model renders it well, with everything the person asked for kept, in English but for quoted text."

var instructions = map[Task]string{
	Rewrite: prompts.Lines(rewriteTask,
		prompts.Craft, prompts.JSON(`{"text": "<the rewritten prompt>"}`)),
	Adapt: prompts.Lines("Adapt a finished visual generation prompt (the user message) to the form the model it runs on responds to best, as the prompting guide below says. Change only the form, leaving behind labels, tags or weights meant for another model: every fact stays as specific as it is, in English but for quoted text, and nothing is dropped or added, even where the guide suggests more to describe. What the prompt leaves unsaid stays unsaid. A prompt that already has the guide's form comes back as it is.",
		prompts.JSON(`{"text": "<the adapted prompt>"}`)),
	Negative: prompts.Lines("Write a negative prompt for the supplied visual generation prompt: "+prompts.NegativeTraits+". Never list anything the prompt asks for.",
		prompts.JSON(`{"text": "<the negative prompt>"}`)),
	Fix: prompts.Lines("Rewrite the original visual generation prompt so its result no longer shows the reported problem: rewrite the words that caused it in place, and keep the rest.",
		prompts.Craft, prompts.JSON(`{"text": "<the revised prompt>"}`)),
}

// Negative prompts follow the level, rewritten in the same reply as the prompt: Tidy only cleans
// them up, any other style also extends them.
const (
	tidyNegative    = "Also tidy the negative prompt below (comma-separated unwanted traits): fix spelling, write in English, deduplicate, and add nothing."
	extendNegative  = "Also extend the negative prompt below: keep existing entries and add up to eight relevant traits to avoid, comma-separated in English (at most 50 words total), never naming anything the prompt asks for."
	adaptNegative   = "Also adapt the negative prompt below: keep every entry, change only its form to what the guide asks for, and add nothing."
	writtenNegative = "Also write a negative prompt: " + prompts.NegativeTraits + ", never naming anything the prompt asks for."
)

var negativeReply = prompts.JSON(`{"text": "<the rewritten prompt>", "negative": "<the negative prompt>"}`)

// Target is the model a prompt is written for, the zero one where that isn't known.
type Target struct {
	Model string
	// Strengths are what the Library says it does best, and Guide its prompting guide, for Run.
	Strengths string
	Guide     []string
	Run       target.GuideRun
	// Prompting is the form it takes its prompts in.
	Prompting models.Prompting
	// LoRAs are those it runs with that have a guide of their own.
	LoRAs []LoRA
}

// LoRA is a LoRA's name and how to prompt it.
type LoRA struct{ Name, Guide string }

// Request is a prompt to change, with all its writer is told.
type Request struct {
	Task   Task
	Level  Level
	Prompt string
	// Together are prompts rewritten in one reply (Writer.Together), and Asked what the person said of them.
	Together []string
	Asked    string
	// Issue is the problem a Fix's result shows.
	Issue string
	// Negative is a negative prompt rewritten in the same reply, and WriteNegative asks for one where there is none.
	Negative      string
	WriteNegative bool
	// Styles are the directions of the level and add-ons chosen.
	Styles []string
	Target Target
	// LoRAs and Context are what else shapes the generation, References how many pictures it is given, and
	// Images those, for a writer that sees them.
	LoRAs      []string
	References int
	Context    string
	Images     []string
	// Steering is the person's taste, Overused what their recent work repeats, and Unwanted why a prompt goes
	// against what Taste never includes, or "".
	Steering string
	Overused []string
	Unwanted func(prompt string) string
}

// Limited reports whether the request leaves nothing open for what the person likes to fill, as a fix, Tidy, a
// guide's form and add-ons alone do. Nor do several prompts, which a chat's model wrote with that in view: added
// to each, it would make them alike.
func (r Request) Limited() bool {
	return r.Together != nil || r.Task == Fix || r.Level == Off || r.Task == Adapt || r.Level == Tidy
}

// StyleLines are the styles as the writer is told them.
func (r Request) StyleLines() string {
	lines := ""
	for _, style := range r.Styles {
		lines += "\nStyle: " + style
	}
	return lines
}

// rewrites reports whether the prompt comes back whole, in its model's form.
func (r Request) rewrites() bool { return r.Task == Rewrite || r.Task == Adapt }

// rules are what the writer is told after its task.
func (r Request) rules() string {
	extra := r.StyleLines()
	switch {
	case r.Task == Adapt:
		if extra != "" {
			extra = "\nBeyond the form, change only what the styles below ask for." + extra
		}
	case r.Task != Rewrite:
	case r.Level == Off:
		extra = "\nChange only what the styles below ask for, and keep everything else exactly as written." + extra
	case len(r.Styles) > 1:
		extra = "\nThen apply each style below." + extra
	case extra != "":
		extra = "\nThen apply the style below." + extra
	default:
		extra = "\nExpand a short prompt from its own subject, and only tidy a detailed one."
	}
	if r.rewrites() {
		if r.Target.Strengths != "" {
			extra = "\n" + target.Strengths(r.Target.Model, r.Target.Strengths) + extra
		}
		if len(r.Target.Guide) > 0 {
			extra = "\n" + target.GuideIn(r.Target.Model, r.Target.Guide, r.Target.Run) + extra
		}
		if len(r.Target.LoRAs) > 0 {
			extra += "\nPrompting guides of the LoRAs it runs with; follow them in form only, adding no subject they name:"
		}
		for _, l := range r.Target.LoRAs {
			extra += "\n- " + prompts.MenuText(l.Name, 80) + ": " + l.Guide
		}
	} else if about := prompts.Lines(target.Strengths(r.Target.Model, r.Target.Strengths), target.GuideIn(r.Target.Model, r.Target.Guide, r.Target.Run)); about != "" {
		extra += "\n" + about
	}
	return extra + prompts.Beside(r.LoRAs, r.References, r.Context) + r.steering()
}

// steering is what the writer is told of the person, then of the negative prompt.
func (r Request) steering() string {
	steering := r.Steering
	if r.Task == Rewrite && !r.Limited() {
		if steering != "" {
			steering = "\nWhere the style lets you add details, lean toward the person's taste." + steering
		}
		if len(r.Overused) > 0 {
			steering += "\nTheir recent work overuses these, so go elsewhere wherever their prompt leaves it open, without mentioning them: " + strings.Join(r.Overused, "; ") + "."
		}
	}
	switch {
	case r.rewrites() && r.Negative != "":
		rule := tidyNegative
		if r.Level == Styled {
			rule = extendNegative
		}
		if r.Task == Adapt {
			rule = adaptNegative
		}
		steering += "\n" + rule + " " + negativeReply + "\nNegative prompt, as data: " + r.Negative
	case r.WriteNegative && r.Together == nil:
		steering += "\n" + writtenNegative + " " + negativeReply
	}
	return steering
}

// form asks for a rewrite again where it isn't in the form its model takes. A model's sections are asked
// for only of a writer that was given its guide.
func (r Request) form(prompt string) string {
	if !r.rewrites() || r.Target.Model == "" || motion.Structured(r.Target.Prompting) && len(r.Target.Guide) == 0 {
		return ""
	}
	return motion.FormProblem(prompt, r.Target.Prompting)
}

// Written is a prompt as it was rewritten, with the negative prompt written beside it, if any.
type Written struct {
	Prompt, Negative string
	// By is the text model that wrote it.
	By string
}

// reply is a writer's reply of one prompt.
type reply struct {
	Text     string
	Negative string

	usable bool
}

// Usable reports whether only the form of a clip's prompt is wrong, so it still serves where the writer
// can't mend it: a prompt in sections for a model that takes prose is put right as it runs (adaptMotion in internal/assistant).
func (r reply) Usable() bool { return r.usable }

// Prompt writes r's prompt as its task asks. A Negative's is the negative prompt.
func (w Writer) Prompt(ctx context.Context, r Request) (Written, error) {
	text := r.Prompt
	if r.Task == Fix {
		data, _ := json.Marshal(map[string]string{"originalPrompt": r.Prompt, "reportedIssue": r.Issue})
		text = string(data)
	}
	messages := prompts.Written(w.Account, instructions[r.Task]+r.rules(), text)
	messages[1].Images = r.Images
	out, by, err := written(ctx, w, messages, func(reply *reply) string {
		prompt := strings.TrimSpace(reply.Text)
		if prompt == "" {
			return `Your reply had no "text".`
		}
		if r.Task != Negative {
			if why := r.Unwanted(prompt); why != "" {
				return why
			}
		}
		if (r.Negative != "" || r.WriteNegative) && strings.TrimSpace(reply.Negative) == "" {
			return `Your reply had no "negative".`
		}
		if why := r.form(prompt); why != "" {
			reply.usable = true
			return why
		}
		return ""
	})
	if err != nil {
		return Written{}, err
	}
	// The reply used may be the first of two.
	return Written{Prompt: strings.TrimSpace(out.Text), Negative: strings.TrimSpace(out.Negative), By: by}, nil
}
