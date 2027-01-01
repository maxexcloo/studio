package motion

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// unseen says a clip's writer had only words for the picture it opens on.
const unseen = "Written from the picture's description, not from looking at it"

// Clip is a clip written with nobody asking, as Dream's are, by a model that looks at the picture it opens on
// where there is one, and otherwise from what is written of it. Once no model could look, none is asked to again,
// so a slow vision model is waited for once.
type Clip struct {
	Brief Brief
	// Pictures are what a model that sees is shown, none once no model could look at them.
	Pictures []string
	// See asks a model that reads images, and Ask the text model.
	See, Ask ideas.Ask
	// Wait is how long all of the clip's writing may take, of which one that looks gets a part.
	Wait time.Duration
	// Before is the prompt of the clip this one carries on from, "" for any other.
	Before string
	// Avoided are the explicit words and tags the person dislikes, which the clip may show only where Given, all it is
	// written from, names them.
	Avoided []string
	Given   string
	// Notes say in Prompt History what the clip was written without, and what was chosen for its picture.
	Notes []string
}

// Look asks messages of a model that sees the clip's picture, and otherwise without it. A refusal is final.
func (c *Clip) Look(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	if len(c.Pictures) > 0 {
		looking, cancel := context.WithTimeout(ctx, c.Wait/3)
		reply, err := c.See(looking, messages)
		cancel()
		if err == nil || asking.Declined("", err) || ctx.Err() != nil {
			return reply, err
		}
		c.Pictures = nil
	}
	messages = slices.Clone(messages)
	messages[1].Images = c.Pictures
	return c.Ask(ctx, messages)
}

// Idea chooses what the clip shows (Brief.Ideas), with a compiler for how each model is asked. A refusal is final, as
// Write's is.
func (c *Clip) Idea(ctx context.Context, compiler func(ideas.Ask) ideas.Compiler, base ideas.Brief) ([]provenance.PromptStep, error) {
	brief := c.Brief
	if len(c.Pictures) > 0 {
		brief.Seeing = true
		seen := brief.Ideas(base)
		seen.Images = c.Pictures
		looking, cancel := context.WithTimeout(ctx, c.Wait/3)
		defer cancel()
		steps, err := compiler(func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			// Summing up recent work needs no eyes.
			if !slices.ContainsFunc(messages, func(m radiance.ChatMessage) bool { return len(m.Images) > 0 }) {
				return c.Ask(ctx, messages)
			}
			return c.See(ctx, messages)
		}).Steps(looking, seen, 1)
		if err == nil {
			return steps, nil
		}
		c.Pictures = nil
		if asking.Declined("", err) || ctx.Err() != nil {
			return nil, err
		}
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("A vision model could not come up with what a clip shows; falling back to the text model", "error", err)
		}
		brief.Seeing = false
	}
	steps, err := compiler(c.Ask).Steps(ctx, brief.Ideas(base), 1)
	if err == nil && brief.Opening != nil {
		steps[0].Detail = strings.TrimPrefix(steps[0].Detail+" · "+unseen, " · ")
	}
	return steps, err
}

// Write writes the clip's prompt from its brief.
func (c *Clip) Write(ctx context.Context) (Written, error) {
	return written(asking.Write(asking.WithJob(ctx, "motion"), c.Brief.Messages(), c.ask, c.check))
}

// ask sends the clip's messages with its picture to a model that sees, and otherwise as they are to the text model.
func (c *Clip) ask(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	if len(c.Pictures) > 0 {
		seen := c.Brief
		seen.Seeing = true
		looked := seen.Messages()
		looked[1].Images = c.Pictures
		if len(messages) > 2 {
			looked = append(looked, messages[2:]...)
		}
		looking, cancel := context.WithTimeout(ctx, c.Wait/2)
		reply, err := c.See(looking, looked)
		cancel()
		if err == nil || asking.Declined("", err) {
			return reply, err
		}
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("A vision model could not write a clip; falling back to the text model", "error", err)
		}
		c.Pictures, c.Notes = nil, append(c.Notes, unseen)
	}
	return c.Ask(ctx, messages)
}

// check is Brief.Check, and that the clip neither replays the one before it nor shows what they dislike.
func (c *Clip) check(written *Written) string {
	problem := c.Brief.Check(written)
	if written.Usable() && c.Before != "" {
		const repeats = "Your prompt repeats the previous clip's prompt; continue from where it ended with a new beat and fresh camera move instead of replaying it."
		got, prev := h3.Descriptive(written.Prompt), h3.Descriptive(c.Before)
		if wording.Normalised(got) == wording.Normalised(prev) {
			return written.Refuse(repeats)
		}
		if wording.Overlap(got, prev, "") >= wording.Repeating {
			problem = written.Fault(problem, repeats)
		}
	}
	if !written.Usable() {
		return problem
	}
	if i := slices.IndexFunc(c.Avoided, func(phrase string) bool {
		return taste.Excluded(written.Prompt, []string{phrase}) && !taste.Excluded(c.Given, []string{phrase})
	}); i >= 0 {
		return written.Refuse(`Your prompt includes "` + c.Avoided[i] + `", which their taste dislikes; rewrite it without that.`)
	}
	return problem
}

// Fit writes prompt, written for another model, in the form of the brief's own (Adapt).
func (b Brief) Fit(ctx context.Context, prompt string, ask ideas.Ask) (Written, error) {
	messages := b.Adapt(prompt)
	return written(asking.Write(asking.WithJob(ctx, "dream"), messages, ask, b.CheckAdapted))
}
