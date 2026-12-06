package chat

import (
	"slices"
	"strings"
	"unicode"
)

// motionApproaches are the kinds of motion idea next-steps offers, in the order the menu
// interleaves them, so the ideas differ in kind rather than in wording.
var motionApproaches = []string{"subtle", "expressive", "camera"}

// cameraMoves are the camera moves a camera idea must name; a held or static camera is subtle.
var cameraMoves = []string{"push in", "push-in", "pushes in", "pull back", "pulls back", "pull out", "pulls out",
	"pans", "panning", "tilts up", "tilts down", "tracking", "tracks alongside", "dolly", "dollies", "arcs around",
	"orbit", "orbits", "crane", "cranes", "zoom", "zooms"}

// cameraTerms are the camera behaviours a motion prompt may name: a move or a held framing.
var cameraTerms = append([]string{"camera", "handheld", "locked-off", "static", "close-up", "wide shot"}, cameraMoves...)

// names reports whether text says one of terms as whole words.
func names(text string, terms []string) bool {
	text = " " + strings.Join(words(text), " ") + " "
	return slices.ContainsFunc(terms, func(term string) bool {
		return strings.Contains(text, " "+strings.Join(words(term), " ")+" ")
	})
}

// namesCamera reports whether text names a camera move or framing.
func namesCamera(text string) bool { return names(text, cameraTerms) }

// words are text's lowercase words.
func words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '-'
	})
}

// minorWords carry no idea of their own, so two ideas sharing them still differ.
var minorWords = map[string]bool{"a": true, "an": true, "and": true, "as": true, "at": true, "her": true, "his": true,
	"in": true, "into": true, "is": true, "it": true, "its": true, "of": true, "on": true, "the": true, "their": true,
	"then": true, "to": true, "with": true, "while": true, "from": true, "by": true, "over": true, "up": true}

// overlap is the share of two texts' distinct content words they have in common (Jaccard).
func overlap(a, b string) float64 {
	set := func(text string) map[string]bool {
		out := map[string]bool{}
		for _, word := range words(text) {
			if !minorWords[word] {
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

// motionIdeas keeps the ideas with a known approach (a camera idea naming its move) that are not
// paraphrases of one kept before, interleaved by approach.
func motionIdeas(ideas []motionIdea) []nextStep {
	byApproach := map[string][]nextStep{}
	var kept []string
	for _, idea := range ideas {
		step := steps([]nextStep{idea.nextStep})
		approach := strings.ToLower(strings.TrimSpace(idea.Approach))
		if len(step) == 0 || !slices.Contains(motionApproaches, approach) ||
			approach == "camera" && !names(step[0].Request, cameraMoves) ||
			slices.ContainsFunc(kept, func(other string) bool { return overlap(other, step[0].Request) >= sameIdea }) {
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
