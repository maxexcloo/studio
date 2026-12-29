package motion

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Ideas is a brief for ideas of what the clip shows, one of which becomes its Concept: base, with what
// Studio knows of the person, asks for scenes that grow out of the clip's opening, fit its length and
// carry out its theme.
func (b Brief) Ideas(base ideas.Brief) ideas.Brief {
	seconds := b.clipSeconds()
	least, most := Beats(seconds)
	events := strconv.Itoa(least)
	if least < most {
		events = fmt.Sprintf("%d to %d", least, most)
	}
	goal := []string{fmt.Sprintf("Each idea is what happens in one clip of %s seconds that starts from %s: %s events in time order, each set off by the one before and leaving things visibly further on, and how the camera follows them.",
		strconv.FormatFloat(seconds, 'f', -1, 64), b.opening(), events),
		"Keep its people, place, style and light, and play the idea at its own register, from quiet to wild. An event may be as small as a look that changes something; a camera move alone is none. Whoever comes in is an adult or an animal who belongs there."}
	if b.Closing != nil {
		goal = append(goal, "The clip ends on the closing image.")
	}
	if b.Directed {
		goal = append(goal, "The request already says what happens, so every idea keeps all its events in order, and the ideas differ in how they play out and how they are filmed.")
	}
	if b.chatLed() {
		goal = append(goal, "The conversation leads the clip: each idea is a next moment of it.")
	}
	if !b.Audio {
		goal = append(goal, "The clip has no sound, so nobody speaks.")
	}
	base.Kind, base.Model, base.Whole, base.Goal = "video", b.Model, true, strings.Join(goal, " ")
	base.Request = prompts.Lines(append([]string{b.Theme}, b.Modifiers...)...)
	base.Context = prompts.Lines(b.Context, b.Source())
	base.About = prompts.Lines(prompts.LoRASelection(b.LoRAs, b.OfferedLoRAs), prompts.LeadLoRAs(b.LeadLoRAs), prompts.Strengths(b.Model, b.Strengths))
	base.Guide = b.guide()
	base.Beside = append(base.Beside, b.Recent...)
	// Recent clips are told by what happens in them, which their sections and framing hide.
	recent := make([]string, 0, len(base.Recent))
	for _, prompt := range base.Recent {
		recent = append(recent, radiance.Line(ActionPreview(prompt), 240))
	}
	base.Recent = recent
	base.Explicit = b.Explicit
	return base
}
