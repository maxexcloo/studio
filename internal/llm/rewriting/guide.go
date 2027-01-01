package rewriting

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Guide drafts a prompting guide, and any negative prompt it calls for, for a generation model of the kind and
// family given, from notes on how it is prompted.
func (w Writer) Guide(ctx context.Context, kind, model, family, notes string) (text, negative string, err error) {
	instruction := prompts.Lines("Draft a prompting guide for the "+kind+" generation model named below: direct rules a prompt writer follows so the model renders prompts well, covering structure, order, length, what to name and what to leave out, in at most 120 words. Follow the notes where they say how the model is prompted; without them keep to what holds for its family, and state nothing you can't support. Add a short comma-separated negative prompt only when the notes show the model takes one; otherwise leave it empty.",
		prompts.JSON(`{"text": "<the guide>", "negative": "<the negative prompt, or empty>"}`), prompts.Data("the notes"))
	about := "Model: " + model + "\nFamily: " + family + "\nNotes: " + notes
	draft, _, err := written(ctx, w, []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: about}}, func(reply *struct{ Text, Negative string }) string {
		if reply.Text = strings.TrimSpace(reply.Text); reply.Text == "" {
			return `Your reply had no "text".`
		}
		return ""
	})
	return draft.Text, strings.TrimSpace(draft.Negative), err
}
