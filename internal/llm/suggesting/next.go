package suggesting

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Menu is a menu of what to make next from a finished item, and what its writer should know.
type Menu struct {
	Item items.Media
	// Mode narrows an image's changes to edits or recreations. With Motion the ideas are of what animating the
	// item could show, or extending it.
	Mode   rewriting.Action
	Motion *Motion
	// Context is where the item came from and the person's direction, and Steering what they like.
	Context, Steering string
	// Offered are what the item's menus last held, which a refresh moves away from.
	Offered []Step
	// Unwanted says why a request goes against what the person never wants, or "".
	Unwanted func(string) string
	// Image is the item's picture, for a writer that reads images.
	Image string
	// CloudOnly never falls back onto a local model.
	CloudOnly bool
}

// menuReply is a writer's ideas for a menu, with those of them and of its earlier replies that can be offered.
type menuReply struct {
	Steps  []Step
	Motion []MotionIdea
	list   []Step
}

// Usable has the ideas a first reply held stand when asking for more fails.
func (r menuReply) Usable() bool { return len(r.list) > 0 }

// Next asks for the ideas a menu's are chosen from (Differing): motion ideas, asked for once more when they are too
// few to fill it, or changes without Motion. A writer that reads images sees the item, so its suggestions follow what
// actually rendered.
func (w Writer) Next(ctx context.Context, m Menu) (list []Step, by string, err error) {
	prompt := []rune(strings.TrimSpace(m.Item.Prompt))
	text := string(prompt[:min(16384, len(prompt))])
	if text == "" {
		text = "(none recorded: work from what it shows)"
	}
	labels := make([]string, len(m.Offered))
	for i, step := range m.Offered {
		labels[i] = step.Label
	}
	instruction := func(seeing bool) string { return m.Instruction(seeing) + prompts.Offered(labels) + m.Steering }
	var ideas []MotionIdea
	asked := false
	request := choosing.Request{Blind: prompts.Written(w.Account, instruction(false), text), Preferred: w.Model, CloudFirst: true, CloudOnly: m.CloudOnly}
	if m.Image != "" {
		request.Seeing = prompts.Written(w.Account, instruction(true), text)
		request.Seeing[1].Images = []string{m.Image}
	}
	reply, by, err := choosing.InOrder(ctx, w.Texts, w.Account, request, func(parsed *menuReply) string {
		if m.Motion != nil {
			given, onlyFilm := len(parsed.Motion), 0
			for _, idea := range parsed.Motion {
				if idea.onlyFilms() {
					onlyFilm++
				}
			}
			ideas = append(ideas, slices.DeleteFunc(parsed.Motion, func(i MotionIdea) bool { return m.Unwanted(i.Step().Words()) != "" })...)
			if parsed.list = m.Motion.Keep(ideas); len(parsed.list) < MotionShown && !asked {
				asked = true
				slog.Info("A menu is short of motion ideas, so more are asked for", "given", given, "kept", len(parsed.list), "onlyCamera", onlyFilm)
				return m.Motion.more(len(parsed.list))
			}
		} else {
			parsed.list = steps(parsed.Steps, m.Unwanted)
		}
		if len(parsed.list) == 0 {
			return "Your reply held no usable ideas."
		}
		return ""
	})
	return reply.list, by, err
}

// Instruction is what the menu's writer is told, who sees the item's picture where seeing says so.
func (m Menu) Instruction(seeing bool) string {
	item := m.Item
	lead := "You suggest changes to a finished " + item.Kind + " a person made in a media studio, drawn from its details below, including what it shows and its tags, and its prompt (the user message)."
	switch {
	case seeing && item.Kind == "video":
		lead = "You suggest what happens next in a finished video a person made in a media studio. The attached picture is the frame it ends on: go by what you see in it, with the video's details and prompt (the user message) as extra context."
	case seeing:
		lead = "You suggest changes to the attached finished " + item.Kind + " a person made in a media studio. Go by what you see in it, with its details and prompt (the user message) as extra context."
	}
	parts := []string{lead}
	add := func(text string) { parts = append(parts, text) }
	// What every menu of an item shares comes first, so it stays cached from one to the next.
	details := []string{"Model: " + cmp.Or(item.Model, "unknown")}
	if item.Width > 0 && item.Height > 0 {
		details = append(details, fmt.Sprintf("Size: %d × %d", item.Width, item.Height))
	}
	if item.Title != "" {
		details = append(details, "Title: "+prompts.MenuText(item.Title, 160))
	}
	if item.Caption != "" {
		details = append(details, "What it shows: "+prompts.MenuText(item.Caption, 600))
	}
	if len(item.Tags) > 0 {
		details = append(details, "Tags: "+prompts.MenuText(strings.Join(item.Tags, ", "), 300))
	}
	add("The " + item.Kind + "'s details, as data:\n" + strings.Join(details, "\n"))
	if m.Context != "" {
		add(strings.TrimPrefix(prompts.ContextLead, "\n") + m.Context)
	}
	switch {
	case m.Motion != nil:
		// The motion ideas below are the whole reply.
	case item.Kind == "video":
		add("Suggest twelve contrasting ways to remake this clip, each grown from what is already in it and in its own register, with the same people, outfits and setting. Studio shows the person the four that differ most.")
	default:
		add("Suggest twelve changes the person will want to click at once, with the subject's identity kept. " + specificChanges)
		switch m.Mode {
		case rewriting.ActionEdit:
			add("Every idea is an edit of this very image that keeps its framing and its place; leave reframing and new locations to Recreate.")
		case rewriting.ActionRecreate:
			add("Every idea makes the picture anew, taking its recognizable subject somewhere distinctly different.")
		default:
			add("Mix edits that keep the composition with recreations that reimagine the scene.")
		}
	}
	format := `{"steps": [{"label": "<label>", "brief": "<short brief>", "request": "<the change>"}]}`
	if m.Motion != nil {
		add(menuItems + "\n" + m.Motion.instruction())
		format = `{"motion": [{"label": "<label>", "brief": "<short brief>", "beats": ["<what happens>", "<what that causes>"], "camera": "<camera move>"}]}`
	} else {
		add(menuItems + " Each request is one sentence of 14 to 35 words saying what visibly changes; Studio writes the full prompt when the person chooses one.")
	}
	add("Reply with JSON only: " + format + ".")
	return strings.Join(parts, "\n")
}
