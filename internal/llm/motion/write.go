package motion

import (
	"context"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/wording"
)

// Directed is the theme of a clip that the person's own instruction leads.
func Directed(instruction string) string {
	return "Custom: the person's instruction. What it says happens does, with what is in the frame, bringing in only what it names, and the beats, camera and any sound are built around it. Where it only says how the clip is filmed or heard, what happens is yours to choose.\nInstruction: " + instruction
}

// Added is what the person says besides the theme they picked.
func Added(instruction string) string { return "\nThe person adds: " + instruction }

// Remade is the context of a clip made from a reference clip's recreated first frame, of which description says what
// the whole of it shows.
func Remade(description string) string {
	return "Recreate the motion, camera movement, pacing and mood of this reference clip:\n" + strings.TrimSpace(description)
}

// written is what asking.Write returned of a clip, who wrote it with it.
func written(w Written, by string, err error) (Written, error) {
	w.By = by
	return w, err
}

// Write writes the prompt of a clip somebody asked for, with images its opening picture for a writer that reads it. A
// clip that carries on from another never replays it.
func (b Brief) Write(ctx context.Context, images []string, ask ideas.Ask) (Written, error) {
	messages := b.Messages()
	messages[1].Images = images
	return written(asking.Write(ctx, messages, ask, func(w *Written) string {
		problem := b.Check(w)
		if w.Usable() && b.Opening != nil && b.Opening.Kind == "video" && b.Opening.Prompt != "" {
			const repeats = "Your prompt repeats the previous clip's action; advance from the final frame into a new beat and camera move instead of replaying it."
			got, prev := h3.Descriptive(w.Prompt), h3.Descriptive(b.Opening.Prompt)
			if strings.EqualFold(strings.Join(strings.Fields(got), " "), strings.Join(strings.Fields(prev), " ")) {
				return w.Refuse(repeats)
			}
			if wording.Overlap(got, prev, "") >= wording.Repeating {
				problem = w.Fault(problem, repeats)
			}
		}
		return problem
	}))
}

// Rewrite writes a clip's prompt again in the form of the brief's model (Adapt).
func (b Brief) Rewrite(ctx context.Context, prompt string, ask ideas.Ask) (Written, error) {
	return written(asking.Write(ctx, b.Adapt(prompt), ask, b.CheckAdapted))
}

// Part is a stretch of a long clip made in Of parts, the one at At, from 0. Whole is the clip's prompt and Before that of
// the part before it.
type Part struct {
	At, Of        int
	Whole, Before string
}

func (p Part) theme() string {
	share := "Leave everything later for the parts after it, and end mid-action rather than on a finish."
	if p.At == p.Of-1 {
		share = "Everything before it has already happened in the earlier parts: bring the clip to its end."
	} else if p.At > 0 {
		share = "Everything before it has already happened in the earlier parts. " + share
	}
	return fmt.Sprintf("This is part %d of %d of one longer clip, made in order and joined without a gap. Share the whole clip below out evenly between the parts, in order, and write only this part's share. %s Keep the people, outfits, voices, place, light, style and way of filming the whole clip has, naming them again in the same words.\nThe whole clip: %s", p.At+1, p.Of, share, p.Whole)
}

// WritePart writes the prompt of a part of a long clip, which carries on from what the one before showed.
func (b Brief) WritePart(ctx context.Context, p Part, ask ideas.Ask) (Written, error) {
	b.Theme, b.Scene = p.theme(), p.Whole
	return written(asking.Write(ctx, b.Messages(), ask, func(w *Written) string {
		if problem := b.Check(w); problem != "" {
			return problem
		}
		if p.At > 0 && wording.Overlap(h3.Descriptive(w.Prompt), h3.Descriptive(p.Before), "") >= wording.Same {
			return "Your prompt repeats the part before; carry on from its last frame into what happens next."
		}
		return ""
	}))
}
