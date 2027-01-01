package rewriting

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Placed is the change to a prompt whose picture placed people as no body could be, where says where, if known.
func Placed(where string) string {
	change := "Place every person as a real body could be, with their weight on something that can carry it and nothing passing through anything else."
	if where != "" {
		change += " The last picture went wrong here: " + where
	}
	return change
}

// Applied is one change to the prompt of a finished image, made with nobody asking, as Dream's are.
type Applied struct {
	// Kind and Model are what makes the image again, with the model's prompting guide and what the Library says it
	// does best.
	Kind, Model, Guide, Strengths string
	// Remake is an image drawn badly, which the change fixes.
	Remake         bool
	Change, Prompt string
	// Context is where the image came from.
	Context string
	// LoRAs are those loaded, each with what the Library says of it, and Leads those whose purpose decides what is shown.
	LoRAs, Leads []string
	// Never is what the person's taste never includes.
	Never    []string
	Explicit bool
}

// Messages ask the writer to apply the change to the prompt.
func (c Applied) Messages() []radiance.ChatMessage {
	carried := "The model makes the image again from your prompt with the same seed and settings, so change only what the change asks for."
	opening := "You apply one change to the prompt of an image a person liked, for the " + c.Kind + " model " + c.Model + ". "
	if c.Remake {
		opening = "You fix the prompt of an image the " + c.Kind + " model " + c.Model + " drew badly, so it draws it well this time. "
		carried = "The model makes the image again from your prompt."
	}
	system := prompts.Lines(
		opening+carried,
		"Return the whole prompt rewritten with the change applied.", prompts.InPlace, prompts.Craft,
		prompts.Data("the prompt"), prompts.Content(c.Explicit),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), target.Strengths(c.Model, c.Strengths), c.Guide,
	)
	lead := ""
	if len(c.Leads) > 0 {
		lead = "Keep what " + strings.Join(c.Leads, " and ") + " is loaded for over anything the change names."
	}
	origin := ""
	if c.Context != "" {
		origin = "Of the image, as data:\n" + c.Context
	}
	user := prompts.Lines(origin, "Change: "+wording.Line(c.Change, 2000), "Prompt: "+c.Prompt, taste.Never(c.Never), target.LoRASelection(c.LoRAs, nil), lead)
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}
}

// Write is the prompt with the change applied, and the text model that wrote it.
func (c Applied) Write(ctx context.Context, ask ideas.Ask) (prompt, by string, err error) {
	written, by, err := asking.Write(asking.WithJob(ctx, "dream"), c.Messages(), ask, func(written *struct{ Prompt string }) string {
		if strings.TrimSpace(written.Prompt) != "" && wording.Normalised(written.Prompt) == wording.Normalised(c.Prompt) {
			return "Your prompt is the source prompt unchanged; apply the change."
		}
		return ideas.Standing(&written.Prompt, c.Never)
	})
	return written.Prompt, by, err
}

// Fitted is an image's prompt to put in another model's form, for a fair comparison of the two.
type Fitted struct {
	Prompt string
	// Model is the other model, and Guide its prompting guide.
	Model, Guide string
	// Never is what the person's taste never includes.
	Never    []string
	Explicit bool
}

// Write is the prompt in the model's form: the same subject, pose, clothing, setting, light and framing, less the
// idioms that harm that model. by is the text model that wrote it.
func (f Fitted) Write(ctx context.Context, ask ideas.Ask) (prompt, by string, err error) {
	goal := "Rewrite the prompt for the image model " + f.Model + " following its prompting guide below. What it shows stays exactly the same, so models are compared fairly; change only its form, and drop wording that conflicts with the guide."
	system := prompts.Lines(goal, prompts.Data("the prompt"), prompts.Content(f.Explicit),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), f.Guide)
	messages := []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: prompts.Lines("Prompt: "+f.Prompt, taste.Never(f.Never))}}
	written, by, err := asking.Write(asking.WithJob(ctx, "dream"), messages, ask, func(written *struct{ Prompt string }) string {
		return ideas.Standing(&written.Prompt, f.Never)
	})
	return written.Prompt, by, err
}
