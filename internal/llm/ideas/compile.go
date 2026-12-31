package ideas

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"golang.org/x/sync/errgroup"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// An Idea is a finished one: its prompt, a menu's words for it and the steps from
// idea to prompt, for Prompt History.
type Idea struct {
	Title  string                   `json:"title"`
	Brief  string                   `json:"brief,omitempty"`
	Idea   string                   `json:"idea"`
	Prompt string                   `json:"prompt"`
	Steps  provenance.PromptHistory `json:"steps,omitempty"`
}

// realised is a reply of Realise.
type realised struct {
	Label, Brief, Prompt string
	usable               bool
	// short is why the check would rather have another.
	short string
}

func (r realised) Usable() bool { return r.usable }

// writers is how many prompts are written at once.
const writers = 4

// nearCopy is the likeness (comparing) past which two finished prompts show one picture: nine tenths
// of the way from any two of the set to the same text.
const nearCopy = 0.9

var realiseInstruction = prompts.Lines(`Write the finished generation prompt of the one idea given last: all of it, and all the person asks for, with only what brings it to life added. The model's prompting guide below decides its length, order and form.`,
	prompts.Craft, prompts.Menu)

// Compile takes a brief all the way to n finished prompts: Choose, then one writer call for each idea,
// so no prompt takes on another's skeleton, then the check. An idea that can't be written or nearly
// copies another is left out and noted in the plan; it fails only where none is left.
func (c Compiler) Compile(ctx context.Context, b Brief, n int, guide string) ([]Idea, Plan, error) {
	plan, err := c.Choose(ctx, b, n)
	if err != nil {
		return nil, plan, err
	}
	out, failed := make([]Idea, len(plan.Ideas)), make([]error, len(plan.Ideas))
	var g errgroup.Group
	g.SetLimit(writers)
	for i := range plan.Ideas {
		g.Go(func() error {
			out[i], failed[i] = c.realise(ctx, b, plan, i, guide)
			return nil
		})
	}
	_ = g.Wait()
	var kept []Idea
	for i, idea := range out {
		if failed[i] == nil {
			kept = append(kept, idea)
		} else {
			err = failed[i]
		}
	}
	if lost := len(out) - len(kept); lost > 0 {
		plan.Lost = append(plan.Lost, fmt.Sprintf("%d of %d ideas couldn't be written", lost, len(out)))
	}
	if len(kept) == 0 {
		return nil, plan, err
	}
	texts := make([]string, len(kept))
	for i, idea := range kept {
		texts[i] = idea.Prompt
	}
	copies, lost := c.Copies(ctx, b, texts)
	if lost != "" && !slices.Contains(plan.Lost, lost) {
		plan.Lost = append(plan.Lost, lost)
	}
	if len(copies) > 0 {
		plan.Lost = append(plan.Lost, fmt.Sprintf("%d nearly copied another or recent work", len(copies)))
		left := kept[:0:0]
		for i, idea := range kept {
			if !slices.Contains(copies, i) {
				left = append(left, idea)
			}
		}
		if kept = left; len(kept) == 0 {
			return nil, plan, asking.ErrUnusable
		}
	}
	// What was lost on the way to the prompts is known only now.
	for i := range kept {
		kept[i].Steps[0].Detail = plan.Detail()
	}
	return kept, plan, nil
}

// realise writes the prompt of the plan's idea at i.
func (c Compiler) realise(ctx context.Context, b Brief, plan Plan, i int, guide string) (Idea, error) {
	ctx, wrote := asking.WithWriters(asking.WithPrompts(asking.WithJob(ctx, "ideas-prompt"), 1))
	idea := plan.Ideas[i]
	system := prompts.Lines(realiseInstruction, b.Rules, b.About, prompts.Content(b.Explicit), prompts.AmericanEnglish, prompts.Data("the request and its context"),
		prompts.JSON(`{"label": "<title>", "brief": "<short brief>", "prompt": "<the prompt>"}`), b.Guide)
	var user []string
	if taste := taste.Taste(b.Taste); taste != "" {
		user = append(user, taste)
	}
	user = append(user, b.given()...)
	if b.Request != "" {
		user = append(user, "The person asks for: "+b.Request)
	}
	user = append(user, "The idea: "+idea)
	check := b.Check
	if check == nil {
		check = b.unwanted
	}
	reply, err := asking.Write(ctx, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: strings.Join(user, "\n"), Images: b.Images}}, c.Ask,
		func(reply *realised) string {
			reply.Prompt, reply.usable = strings.TrimSpace(reply.Prompt), false
			if reply.Prompt == "" || len(reply.Prompt) > 16384 {
				return `Your reply had no usable "prompt".`
			}
			if found := prompts.RefersBack(reply.Prompt); found != "" {
				return `Your prompt refers to another prompt ("` + found + `"); write it to stand on its own.`
			}
			if why := check(reply.Prompt); why != "" {
				return why
			}
			reply.usable = true
			if !wording.TakesUp(reply.Prompt, idea, b.Request+"\n"+b.Source) {
				reply.short = "Your prompt passes over the idea; write it so it plainly shows this: " + idea + "."
			} else if b.Prefer != nil {
				reply.short = b.Prefer(reply.Prompt)
			}
			return reply.short
		})
	if err != nil {
		return Idea{}, err
	}
	if reply.short != "" {
		guide = strings.TrimPrefix(guide+" · Used although its check asked for another try", " · ")
	}
	written := provenance.StepWritten
	if b.Source != "" {
		written = provenance.StepVaried
	}
	steps := provenance.PromptHistory{plan.Step(i)}.With(provenance.PromptStep{Step: written, Model: wrote.Last(), Detail: guide, Prompt: reply.Prompt})
	return Idea{Title: wording.Line(reply.Label, 40), Brief: wording.Line(reply.Brief, 60), Idea: idea, Prompt: reply.Prompt, Steps: steps}, nil
}

// sameVariation is the overlap of what two variations of one prompt change past which they are one
// idea.
const sameVariation = 0.7

// Checks is the first problem any of several checks finds.
func Checks(all ...func(string) string) func(string) string {
	return func(prompt string) string {
		for _, check := range all {
			if check == nil {
				continue
			}
			if why := check(prompt); why != "" {
				return why
			}
		}
		return ""
	}
}

// Copies are the positions of finished prompts that nearly copy the brief's recent work or an earlier
// one of them, and why they were compared by words where they weren't by meaning. Variations of one
// prompt share most of it, so they compare by what they change.
func (c Compiler) Copies(ctx context.Context, b Brief, written []string) (out []int, lost string) {
	if b.Source != "" {
		for i, text := range written {
			if strings.EqualFold(text, strings.TrimSpace(b.Source)) || slices.ContainsFunc(written[:i], func(other string) bool { return wording.Overlap(text, other, b.Source) >= sameVariation }) {
				out = append(out, i)
			}
		}
		return out, ""
	}
	texts := slices.Clone(written)
	for _, text := range b.Recent[:min(shownRecent, len(b.Recent))] {
		texts = append(texts, wording.Line(text, 2*gist))
	}
	near, compared, lost := c.comparing(ctx, texts, len(written), b.Request)
	if compared == "" {
		// A few words can hold all of another's, so by words only whole texts compare.
		near = func(i, j int) float64 {
			if strings.EqualFold(texts[i], texts[j]) {
				return 1
			}
			return wording.Overlap(texts[i], texts[j], "")
		}
	}
	for i := range written {
		for j := range texts {
			if (j < i && !slices.Contains(out, j) || j >= len(written)) && near(i, j) >= nearCopy {
				out = append(out, i)
				break
			}
		}
	}
	return out, lost
}
