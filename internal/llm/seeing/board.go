package seeing

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// Pinned is a picture on a board, by its caption and the prompt that made it.
type Pinned struct {
	Caption string `json:"caption,omitempty"`
	Prompt  string `json:"prompt,omitempty"`
}

// Told is a board's pictures as its writer is told of them.
func Told(pictures []Pinned) (string, error) {
	told := make([]Pinned, len(pictures))
	for i, p := range pictures {
		told[i] = Pinned{prompts.MenuText(p.Caption, 600), prompts.MenuText(p.Prompt, 1200)}
	}
	text, err := json.Marshal(told)
	return string(text), err
}

// Board is a few pictures to find the shared look of, for an image model to make more like them.
type Board struct {
	// Told is the pictures in words (Told), and Images those that could be read.
	Told   string
	Images []string
	// Model is written for, and About is what its writer is told of it.
	Model, About string
	// Steering is the person's taste, and Unwanted why words go against what Taste never includes, or "".
	Steering string
	Unwanted func(words string) string
}

// Look is what a board's pictures share, and a new prompt in that look.
type Look struct{ Name, Brief, Look, Prompt string }

// Board has a model that reads images write what a board's pictures share and a new prompt in that look, or a text
// model from their captions and prompts where none can.
func (r Reader) Board(ctx context.Context, b Board) (Look, error) {
	instruction := prompts.Lines(`You find the look a set of pictures share, for making more like them. The user message lists each picture's caption and the prompt that made it, as data, with the pictures themselves where you are given them. Keep to what most of them have in common and leave out what only one shows.`,
		`"name" is a title of two to four words. "brief" is one or two sentences on what they show. "look" is how they are made to look, in at most 40 words separated by commas. "prompt" is a new prompt for the image model `+b.Model+` with a fresh subject that belongs among them, rendered in that look, as the model's prompting guide asks when there is one. `+prompts.Craft,
		prompts.JSON(`{"name": "<title>", "brief": "<what they show>", "look": "<shared style>", "prompt": "<new prompt>"}`),
		b.About) + b.Steering
	check := func(r *Look) string {
		r.Name, r.Brief, r.Look, r.Prompt = prompts.MenuText(r.Name, 80), prompts.MenuText(r.Brief, 1000), prompts.MenuText(r.Look, 600), strings.TrimSpace(r.Prompt)
		if r.Name == "" || r.Brief == "" || r.Look == "" || r.Prompt == "" || len(r.Prompt) > 16384 {
			return `Your reply needs a usable "name", "brief", "look" and "prompt".`
		}
		return b.Unwanted(r.Look + ". " + r.Prompt)
	}
	blind := prompts.Written(r.Account, instruction, b.Told)
	seeing := slices.Clone(blind)
	seeing[1].Images = b.Images
	if len(b.Images) == 0 {
		seeing = nil
	}
	answer, _, err := choosing.InOrder(ctx, r.Texts, r.Account, choosing.Request{Seeing: seeing, Blind: blind}, check)
	return answer, err
}
