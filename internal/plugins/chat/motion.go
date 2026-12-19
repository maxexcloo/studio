package chat

import (
	"slices"
	"strings"
	"unicode"
)

// motionApproaches are the grounded motion directions next-steps offers, in the order the menu
// interleaves them so every suggestion feels distinct while staying true to the opening image.
var motionApproaches = []string{"moment", "action", "dialogue", "camera", "atmosphere"}

// motionIdeasInstruction asks for next-steps' motion ideas: concise, grounded clip directions
// aligned with internal/motion's single-story principles.
const motionIdeasInstruction = `Under "motion", suggest up to four distinct, grounded ideas for a 5 to 10 second video clip with natural sound, opening on this exact image as its first frame. Start from what the image actually shows: who or what is here, what they are in the middle of, what props are within reach, and the light and place. Make each idea a different kind, choosing from:
- "moment": continue what the subject is already doing and show its plain, immediate result.
- "action": one committed, physically believable movement using what is already within reach, with clear weight and follow-through.
- "dialogue": one brief, natural spoken line in double quotes to someone in or just out of frame, with a reply or quiet reaction. Only when a person is in frame; never address the camera.
- "camera": one slow, motivated camera move (push in, pull back, arc, crane, track) that reveals or isolates something meaningful in the scene while life continues naturally.
- "atmosphere": a natural shift in light, weather, or surroundings already supplied by the place, and how the subject calmly responds.
Each request is one clear direction of at most 45 words in the present tense: who moves and how, the camera behavior, any single helpful cut, any quoted line, and the natural sound. Keep everyone's identity, outfit, and setting consistent; add no new characters, unexplained noises, whip-pans, contrived twists, idle breathing/swaying, or smiling at the camera.`

// cameraMoves are the camera moves a camera idea must name.
var cameraMoves = []string{"push in", "push-in", "pushes in", "dolly", "dollies", "pull back", "pulls back", "pull out",
	"pulls out", "pan", "pans", "tilt", "tilts", "tracking", "tracks", "truck", "trucks",
	"arc", "arcs", "orbit", "orbits", "crane", "cranes", "handheld", "rack focus", "racks focus", "zoom", "zooms"}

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
