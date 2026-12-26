package chat

import (
	"slices"
	"strings"
	"unicode"
)

// motionApproaches are the bold motion directions next-steps offers, in the order the menu
// interleaves them so every suggestion feels distinct while staying true to the opening image.
var motionApproaches = []string{"action", "twist", "camera", "dialogue", "atmosphere"}

// motionIdeasInstruction asks for next-steps' motion ideas: grounded, natural clip directions
// faithful to the opening image's mood and origin context.
const motionIdeasInstruction = `Under "motion", suggest four genuinely interesting, watchable ideas for a 5 to 10 second video clip with natural sound, opening on this exact image as its first frame. Read what the image actually shows—its people or objects, pose, expression, clothing, props within reach, light, and setting—together with any chat, series, project, or taste context below, and preserve the image's emotional register. If the subject looks calm, serious, focused, reserved, tired, moody, or neutral, keep that register—never force a smile, grin, laugh, wink, or glance at the camera unless the image or context clearly invites it. Every idea should build 1 to 2 connected, physically grounded movements with purposeful interaction with props or the environment and a clear camera behavior (a steady locked-off frame is fine when stillness heightens the moment). Make each idea a different kind, choosing four approaches that genuinely fit this scene from:
- "action": a committed physical progression growing out of the opening pose—real movement through the space or purposeful use of specific props or surroundings, with natural weight and follow-through.
- "twist": a grounded, intriguing turn inside this world—a small discovery, physical mishap, environmental shift, or sudden change of plan—matched to the scene's mood rather than forced comedy.
- "camera": a motivated camera move (dolly, tracking shot, crane, lateral slide past foreground, pan, tilt, rack focus, or pull-back reveal—avoiding a generic push-in or orbit unless the framing calls for it) that opens up the space while the subject carries out a concrete action.
- "dialogue": a natural, unforced spoken line or quick back-and-forth in double quotes between two or more people visibly in frame together—matched to the scene's tone, never bossy, scolding, commanding, or theatrical unless the scene asks for it—with natural human voices matched to the people and setting (only naming a specific accent when the people or setting imply one), paired with grounded physical action and natural sound. Only when two or more people are visibly in frame together (never make a lone person talk, mutter, or whisper to themselves, to objects, or to an imaginary off-screen person, and never invent an off-screen voice replying); never address the camera.
- "atmosphere": a clear shift in the surrounding environment, light, weather, or nearby activity that belongs to this location, with the subject responding naturally—quiet, restrained physical continuity is welcome when it fits the image.
Never suggest idle micro-fidgets (blinking, breathing, subtle swaying, smiling softly at the camera). Avoid repeating cliché tropes across images; invent what belongs uniquely to this frame and its context.
Each request is one concrete direction of 20 to 50 words in the present tense, played as one continuous take with no jarring cuts: 1 to 2 specific actions and tactile details, camera behavior, any quoted exchange when multiple people are visible, and natural sound. Describe all actions at crisp real-time speed and avoid slow-motion wording (slowly, lingering, unhurried, lagging). Keep it physically believable and finishable in one clip, preserving identity, outfit, mood, and setting with no new characters or scene jumps.`

// cameraMoves are the camera moves a camera idea must name.
var cameraMoves = []string{"push in", "push-in", "pushes in", "pushing in", "dolly", "dollies", "dollying",
	"pull back", "pull-back", "pulls back", "pulling back", "pull out", "pulls out", "pulling out",
	"pan", "pans", "panning", "tilt", "tilts", "tilting", "tracking", "tracks", "truck", "trucks", "trucking",
	"arc", "arcs", "arcing", "orbit", "orbits", "orbiting", "crane", "cranes", "craning", "handheld",
	"rack focus", "racks focus", "racking focus", "zoom", "zooms", "zooming",
	"wide reveal", "reveal", "reveals", "gliding", "sweeping"}

// names reports whether text says one of terms as whole words.
func names(text string, terms []string) bool {
	text = " " + strings.Join(words(text), " ") + " "
	return slices.ContainsFunc(terms, func(term string) bool {
		return strings.Contains(text, " "+strings.Join(words(term), " ")+" ")
	})
}

// words are text's lowercase words.
func words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '-'
	})
}

// quotes reports whether text quotes a spoken line.
func quotes(text string) bool {
	return strings.Count(text, `"`) >= 2 || strings.Contains(text, "“") || strings.Contains(text, "<d>")
}

// minorWords carry no idea of their own, so two ideas sharing them still differ.
var minorWords = map[string]bool{"a": true, "an": true, "and": true, "as": true, "at": true, "her": true, "his": true,
	"in": true, "into": true, "is": true, "it": true, "its": true, "of": true, "on": true, "the": true, "their": true,
	"then": true, "to": true, "with": true, "while": true, "from": true, "by": true, "over": true, "up": true,
	"camera": true, "shot": true, "cuts": true, "cut": true, "close-up": true}

// overlap is the share of two texts' distinct content words they have in common (Jaccard), leaving
// out the words to ignore.
func overlap(a, b string, ignore map[string]bool) float64 {
	set := func(text string) map[string]bool {
		out := map[string]bool{}
		for _, word := range words(text) {
			if !minorWords[word] && !ignore[word] {
				out[word] = true
			}
		}
		return out
	}
	x, y := set(a), set(b)
	shared := 0
	for word := range x {
		if y[word] {
			shared++
		}
	}
	if union := len(x) + len(y) - shared; union > 0 {
		return float64(shared) / float64(union)
	}
	return 1
}

// sameIdea is the word overlap past which two motion ideas are paraphrases of one.
const sameIdea = 0.5

// motionIdea is a next-steps motion idea as the writer returns it, with its approach.
type motionIdea struct {
	nextStep
	Approach string `json:"approach"`
}

// fitsApproach reports whether an idea delivers what its approach promises: dialogue quotes a line,
// and a camera idea names its move.
func fitsApproach(approach, request string) bool {
	switch approach {
	case "dialogue":
		return quotes(request)
	case "camera":
		return names(request, cameraMoves)
	}
	return slices.Contains(motionApproaches, approach)
}

// motionIdeas keeps the ideas that fit a known approach and are not paraphrases of one kept
// before, interleaved by approach so the offered items differ in kind.
func motionIdeas(ideas []motionIdea) []nextStep {
	byApproach := map[string][]nextStep{}
	var kept []string
	for _, idea := range ideas {
		step := steps([]nextStep{idea.nextStep})
		approach := strings.ToLower(strings.TrimSpace(idea.Approach))
		if len(step) == 0 || !fitsApproach(approach, step[0].Request) ||
			slices.ContainsFunc(kept, func(other string) bool { return overlap(other, step[0].Request, nil) >= sameIdea }) {
			continue
		}
		kept = append(kept, step[0].Request)
		byApproach[approach] = append(byApproach[approach], step[0])
	}
	var out []nextStep
	for round := 0; len(out) < len(kept); round++ {
		for _, approach := range motionApproaches {
			if round < len(byApproach[approach]) {
				out = append(out, byApproach[approach][round])
			}
		}
	}
	return steps(out)
}
