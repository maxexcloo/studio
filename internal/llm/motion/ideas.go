package motion

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
)

// Ideas is a brief for ideas of what the clip shows, one of which becomes its Concept: base, with what
// Studio knows of the person, asks for scenes that grow out of the clip's opening, fit its length and
// carry out its theme. The work they liked shows other people in other places, which a clip can't go to,
// so it stays out and their taste speaks through its lines alone.
func (b Brief) Ideas(base ideas.Brief) ideas.Brief {
	seconds := b.clipSeconds()
	least, most := Beats(seconds)
	events, few := fmt.Sprintf("up to %d", most), "One event that fills the clip is as good as several, and may"
	if seconds >= LongSeconds {
		events, few = fmt.Sprintf("%d to %d", least, most), "An event may"
	}
	from, opens := "starts from "+b.opening(), "The scene the clip opens on: "
	continues := b.Opening != nil && b.Opening.Kind == "video"
	switch {
	case continues:
		from, opens = "carries on from the last frame of the clip before it", "The clip it carries on from, all of which has already happened: "
	case b.Closing != nil:
		opens = "The picture that is the clip's first frame and the one that is its last: "
	case b.Opening != nil:
		opens = "The picture that is the clip's first frame: "
	}
	goal := []string{fmt.Sprintf("Each idea is what happens in one clip of %s seconds that %s: %s events in time order, each set off by the one before, and how the camera follows them.",
		strconv.FormatFloat(seconds, 'f', -1, 64), from, events),
		"Keep its people, place, style and light, and play the idea at its own register, from quiet to wild. " + few + " be as small as a look that changes something; a camera move alone is none. Whoever comes in is an adult or an animal who belongs there."}
	if continues {
		goal = append(goal, "Something new follows from where that clip left everyone, and nothing it showed happens again.")
	}
	if b.Opening != nil {
		goal = append(goal, "Nobody and nothing is there at the start that the first frame doesn't show; whoever or whatever else an idea needs comes in or comes about.")
	}
	if b.Opening != nil && b.Seeing {
		attached := "The frame it starts from is attached: go by what you see in it over what is written of it."
		if b.SeeingEnd {
			attached = "The frames it starts from and ends on are attached, in that order: go by what you see in them over what is written of them."
		}
		goal = append(goal, attached)
	}
	if b.Closing != nil {
		goal = append(goal, "The clip ends on the closing image.")
	}
	if b.Directed {
		goal = append(goal, "Whatever the request already says happens, every idea keeps, all of it in order; the ideas differ in the rest, in how it plays out and in how it is filmed.")
	}
	if b.chatLed() {
		goal = append(goal, "Where the request doesn't say what happens, the conversation leads the clip: each idea is a next moment of it.")
	}
	switch {
	case b.Audio && b.Decided.Silent:
		goal = append(goal, "Nobody speaks, as the theme or a modifier asks, unless the person's own words have someone speak.")
	case b.Audio && b.Talk:
		goal = append(goal, Talking+" "+Answering)
	case !b.Audio || !b.Decided.Speech:
		goal = append(goal, Sound(b.Audio))
	}
	base.Kind, base.Model, base.Whole, base.Goal = "video", b.Model, true, strings.Join(goal, " ")
	base.Request = prompts.Lines(append([]string{b.Theme}, b.Modifiers...)...)
	base.Context, base.Opens = b.Context, opens+strings.TrimPrefix(b.Source(), sourceLead)
	base.Likes, base.Towards, base.Away = nil, nil, nil
	base.About = prompts.Lines(target.LoRASelection(b.LoRAs, b.OfferedLoRAs), target.LeadLoRAs(b.LeadLoRAs), target.Strengths(b.Model, b.Strengths))
	base.Guide = b.guide()
	base.Beside = append(base.Beside, b.Recent...)
	// Only their latest clips count, not their pictures, and those are told by what happens in them, which
	// their sections and framing hide: a run of clips differs in its events, not only in place or clothes.
	recent := make([]string, 0, len(base.Clips))
	for _, prompt := range base.Clips {
		recent = append(recent, happened(prompt))
	}
	base.Recent, base.Clips = recent, nil
	base.Explicit = b.Explicit
	return base
}
