package suggesting

import (
	"context"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Approach is a template a writer may choose, and what it is in a few words.
type Approach struct{ Name, Is string }

// choose asks for one of several approaches to a picture, as asks says, and for a change, which of them the picture
// shows already.
func choose(asks string, approaches []Approach, change bool) string {
	for _, approach := range approaches {
		asks += "\n- " + approach.Name + ": " + approach.Is
	}
	first, form := "", `{"choice": "<the name of the one chosen>"}`
	if change {
		first = "First name every approach whose result the picture already shows, then choose one that is not among them."
		form = `{"shown": ["<the name of each already shown>"], "choice": "<the name of the one chosen>"}`
	}
	return prompts.Lines(asks, first, "Only choose; the picture is written of below, and attached where you can see it.",
		prompts.Data("what is written of it"), prompts.JSON(form))
}

// Choose has a text model choose one of approaches by their names and what they are, as asks says, from what is
// written of the picture and the images it may see, and returns which. It is asking.ErrUnusable where the model names
// none of them, twice.
//
// What a picture already shows always suits it, but as a change would change nothing. So for a change the model also
// names those, and one it chooses all the same is refused; after a second such reply the first of the rest, as
// ordered, is taken, or it is asking.ErrUnusable where the picture shows them all. A clip may go on with what its
// picture shows.
func Choose(ctx context.Context, asks string, approaches []Approach, change bool, about string, images []string, ask func(context.Context, []radiance.ChatMessage) (string, error)) (picked int, err error) {
	named := func(reply string) int {
		// Some answer with the whole line.
		name, _, _ := strings.Cut(reply, ":")
		return slices.IndexFunc(approaches, func(a Approach) bool {
			return strings.EqualFold(a.Name, strings.TrimSpace(reply)) || strings.EqualFold(a.Name, strings.TrimSpace(name))
		})
	}
	// Both replies' count, or the second could keep its choice by no longer naming it as shown.
	shown, refused := make([]bool, len(approaches)), false
	_, _, err = asking.Write(asking.WithJob(ctx, "template-pick"),
		[]radiance.ChatMessage{{Role: "system", Content: choose(asks, approaches, change)}, {Role: "user", Content: about, Images: images}}, ask,
		func(reply *struct {
			Shown  []string
			Choice string
		}) string {
			if change {
				for _, name := range reply.Shown {
					if i := named(name); i >= 0 {
						shown[i] = true
					}
				}
			}
			picked = named(reply.Choice)
			if picked >= 0 && !shown[picked] {
				return ""
			}
			if rest := slices.Index(shown, false); refused && rest >= 0 {
				slog.Info("A text model kept choosing what the picture already shows, so the first of the rest is taken", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "taken", approaches[rest].Name)
				picked = rest
				return ""
			}
			if picked < 0 {
				return `Your reply's "choice" is none of the names given.`
			}
			refused = true
			return `The picture already shows your reply's "choice"; choose one it does not show.`
		})
	return picked, err
}
