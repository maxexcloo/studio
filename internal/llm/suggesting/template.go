package suggesting

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Approach is a template a writer may choose, and what it is in a few words.
type Approach struct{ Name, Is string }

// choose asks for one of several approaches to a picture, as asks says.
func choose(asks string, approaches []Approach) string {
	for _, approach := range approaches {
		asks += "\n- " + approach.Name + ": " + approach.Is
	}
	return prompts.Lines(asks, "Only choose; the picture is written of below, and attached where you can see it.",
		prompts.Data("what is written of it"), prompts.JSON(`{"choice": "<the name of the one chosen>"}`))
}

// Choose has a text model choose one of approaches by their names and what they are, as asks says, from what is
// written of the picture and the images it may see, and returns which. It is asking.ErrUnusable where the model names
// none of them, twice.
func Choose(ctx context.Context, asks string, approaches []Approach, shown string, images []string, ask func(context.Context, []radiance.ChatMessage) (string, error)) (picked int, err error) {
	_, err = asking.Write(asking.WithJob(ctx, "template-pick"),
		[]radiance.ChatMessage{{Role: "system", Content: choose(asks, approaches)}, {Role: "user", Content: shown, Images: images}}, ask,
		func(reply *struct{ Choice string }) string {
			// Some answer with the whole line.
			name, _, _ := strings.Cut(reply.Choice, ":")
			picked = slices.IndexFunc(approaches, func(a Approach) bool {
				return strings.EqualFold(a.Name, strings.TrimSpace(reply.Choice)) || strings.EqualFold(a.Name, strings.TrimSpace(name))
			})
			if picked < 0 {
				return `Your reply's "choice" is none of the names given.`
			}
			return ""
		})
	return picked, err
}
