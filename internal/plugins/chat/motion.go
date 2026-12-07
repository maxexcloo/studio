package chat

import (
	"slices"
	"strings"
	"unicode"
)

// motionApproaches are the kinds of motion idea next-steps offers, in the order the menu
// interleaves them, so the ideas differ in kind rather than in wording.
var motionApproaches = []string{"dialogue", "action", "camera", "twist", "sequence", "mood"}

// motionIdeasInstruction asks for next-steps' motion ideas: complete clip directions of different kinds.
const motionIdeasInstruction = `Under "motion", suggest four ideas for a video clip of about 5 to 10 seconds, with sound, that starts from this image as its first frame. First note from the details below who and what it shows, the setting, the props within reach and the light. Make the four different kinds, each built on a different detail of this image, choosing from:
- "dialogue": someone in the frame says one or two short, natural lines, quoted in double quotes, to someone in or just out of frame, and gets a reply or a reaction. Only when a person is in the frame.
- "action": a committed physical action with the setting, a prop or another person or animal in frame, with its impact and follow-through.
- "camera": a cinematic camera piece: a named move (dolly in, push in, pull out, orbit, crane up, whip pan, tracking shot, rack focus, handheld) with a reason, ending on a framing that reveals or isolates something.
- "twist": a surprise this scene makes plausible (something darts in from out of frame, a prop misbehaves, an unseen sound) and the reaction to it.
- "sequence": two or three shots joined by cuts (such as a wide, an insert of a detail, then a reaction), each shot named by its size and what it adds.
- "mood": the light or weather changes for a reason the place supplies (a lamp switched on, lightning, the sun breaking through) and the scene answers it.
Each request is a complete direction of at most 50 words in the present tense: who acts and how, the shot sizes and camera, any cut, any spoken line in quotes, and the key sound. Keep everyone's identity and outfit and the place, add no new main character, and keep physics believable unless the image is stylized. Skip idle motion (breathing, swaying, hair in the wind) and smiling or looking at the camera.`

// cameraMoves are the camera moves a camera idea must name.
var cameraMoves = []string{"push in", "push-in", "pushes in", "dolly", "dollies", "pull back", "pulls back", "pull out",
	"pulls out", "pan", "pans", "whip pan", "whip pans", "whip-pans", "tilt", "tilts", "tracking", "tracks", "truck", "trucks",
	"arc", "arcs", "orbit", "orbits", "crane", "cranes", "handheld", "rack focus", "racks focus", "zoom", "zooms"}

// cameraTerms are the camera language a motion prompt may use: a move, a framing or an angle.
var cameraTerms = append([]string{"camera", "static", "close-up", "wide shot", "medium shot", "insert", "over-the-shoulder",
	"low angle", "low-angle", "high angle", "overhead", "point of view", "pov"}, cameraMoves...)

// cutTerms name a cut between shots in prose or H3's shot markers.
var cutTerms = []string{"cut", "cuts", "cuts to", "hard cut", "shot 2"}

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

// fitsApproach reports whether an idea does what its approach promises: dialogue quotes a line, a
// camera idea names its move and a sequence names a cut.
func fitsApproach(approach, request string) bool {
	switch approach {
	case "dialogue":
		return quotes(request)
	case "camera":
		return names(request, cameraMoves)
	case "sequence":
		return names(request, cutTerms)
	}
	return slices.Contains(motionApproaches, approach)
}

// motionIdeas keeps the ideas that fit a known approach and are not paraphrases of one kept
// before, interleaved by approach so the first few differ in kind.
func motionIdeas(ideas []motionIdea) []nextStep {
	byApproach := map[string][]nextStep{}
	var kept []string
	for _, idea := range ideas {
		step := steps([]nextStep{idea.nextStep})
		approach := strings.ToLower(strings.TrimSpace(idea.Approach))
		if len(step) == 0 || !fitsApproach(approach, step[0].Request) ||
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
