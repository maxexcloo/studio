package motion

import (
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Structured reports whether a model's clips take a prompt format of their own, which prose must be
// put into before one runs.
func Structured(p models.Prompting) bool { return p.Format == h3.Sections }

// Adapted reports whether prompt already has the format the model's prompts take.
func Adapted(prompt string, p models.Prompting) bool {
	return Structured(p) == strings.Contains(prompt, h3.Description)
}

// FormProblem asks for prompt again where it isn't in the format the model takes its prompts in, or is "".
func FormProblem(prompt string, p models.Prompting) string {
	switch {
	case Adapted(prompt, p):
		return ""
	case Structured(p):
		return "Your prompt lacks the sections the model's guide asks for; write them all, in its order."
	}
	return "Your prompt has section labels, which this model doesn't read; write it as plain prose."
}

// Plain is a sectioned prompt as one line of prose, its sound and music with it. It calls the pictures the
// clip opens and ends on by name, where its first two are those, and leaves out its numbers for any other.
func Plain(prompt string, opening, closing bool) string {
	var names []string
	if opening {
		names = append(names, "the opening image")
		if closing {
			names = append(names, "the closing image")
		}
	}
	text := h3.Descriptive(h3.Pictures(strings.ReplaceAll(prompt, h3.FirstFrame, ""), names...))
	return strings.TrimSuffix(strings.Join(strings.Fields(text), " "), " N/A")
}

// Adapt makes the brief that of prompt, written for another model, and asks for it again in this
// one's own form with the same events. The reply is checked with CheckAdapted.
func (b *Brief) Adapt(prompt string) []radiance.ChatMessage {
	b.Theme, b.ManyShots = prompt, strings.Contains(prompt, "[Shot 2]") || proseCut.MatchString(prompt)
	goal := "Rewrite this video prompt for the video model " + b.Model + " in its own form. Keep exactly the same people, events and their order, mood, camera move, spoken words and sounds; change the length, order, detail and format to what this model responds to best."
	if Structured(b.Prompting) {
		opening := "starting with [Shot 1]"
		if b.Opening != nil {
			opening += ", referencing <Picture 1>"
		}
		if b.Closing != nil {
			opening += " and ending on <Picture 2>"
		}
		goal += "\nUse MiniMax H3's three sections in order: integrated_multimodal_description: (" + opening + "), overall_soundscape:, and non_diegetic_music: (N/A unless the prompt has music). Studio adds H3's first-frame line itself, so don't write it."
	} else {
		goal += "\nWrite one clean present-tense paragraph without H3 section labels, [Shot] markers, <Picture 1> tags, or <d> dialogue tags."
	}
	system := prompts.Lines(goal, Natural, prompts.Data("the prompt"), prompts.Content(b.Explicit), prompts.AmericanEnglish,
		prompts.JSON(`{"prompt": "<the prompt>"}`), b.guide())
	return []radiance.ChatMessage{{Role: "system", Content: system},
		{Role: "user", Content: prompts.Lines("Prompt: "+prompt, prompts.Never(b.Never))}}
}

// CheckAdapted is Check for Adapt's reply, which also leaves the other model's format behind: Studio
// takes out what a usable one still carries.
func (b Brief) CheckAdapted(w *Written) string {
	problem := b.Check(w)
	if w.usable && !Structured(b.Prompting) && (h3.Descriptive(w.Prompt) != w.Prompt || strings.Contains(w.Prompt, "<Picture ")) {
		w.Prompt = Plain(w.Prompt, b.Opening != nil, b.Closing != nil)
		problem = strings.TrimSpace(problem + " Your prompt still carries MiniMax H3 labels or tags; rewrite it as one plain present-tense paragraph.")
	}
	return problem
}
