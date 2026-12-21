package chat

import (
	"slices"
	"strings"
	"unicode"
)

// motionApproaches are the bold motion directions next-steps offers, in the order the menu
// interleaves them so every suggestion feels distinct while staying true to the opening image.
var motionApproaches = []string{"action", "twist", "camera", "dialogue", "atmosphere"}

// motionIdeasInstruction asks for next-steps' motion ideas: concise, vivid, genuinely varied clip
// directions grounded in the actual image without biasing toward bossy or repetitive tropes.
const motionIdeasInstruction = `Under "motion", suggest four vivid, genuinely varied ideas for a 5 to 10 second video clip with natural sound, opening on this exact image as its first frame. Start by reading what the image actually shows—its mood, people or objects, posture, props within reach, light, and setting—and let each idea grow organically out of the scene rather than forcing the same formula or bossy tone onto every image. Match the tone to the picture (warm, playful, tense, quiet, wry, kinetic, or atmospheric). Make each idea a different kind, choosing four approaches that genuinely fit this image from:
- "action": a clear, physically grounded movement or interaction that flows naturally from what the subject is already doing or holding, with real momentum and follow-through.
- "twist": an unexpected or delightful turn right inside the scene that turns the still frame into a real story moment—a realization, a playful interruption, or a shift in intention—without leaving the place.
- "camera": a motivated camera move that transforms how we read the subject and space. Name the specific camera move that best earns this composition—vary naturally and avoid generic circling or orbiting around the subject unless the framing truly calls for it.
- "dialogue": a natural, unforced spoken line in double quotes between two or more people visibly in frame together—warm, curious, wry, or candid, never bossy, scolding, teasing/taunting, commanding, or theatrical unless the scene asks for it—with grounded non-generic voices and accents suited to the people and setting (varying away from generic American unless the scene calls for it), paired with expressive body language and natural sound. Only when two or more people are visibly in frame together (never make a lone person talk to themselves or an imaginary off-screen person, and never invent an off-screen voice replying); never address the camera.
- "atmosphere": a tangible change in the surrounding environment, light, weather, or mood that belongs specifically to this place and visibly alters how the scene feels and how the subject responds.
Never suggest timid micro-motions on their own (blinking, breathing, subtle head turns, gently swaying, smiling softly). Avoid repeating cliché tropes across images; invent what belongs uniquely to this frame.
Each request is one clear direction of at most 45 words in the present tense, played as one continuous take with no jarring cuts: who moves and how, the camera behavior, any quoted exchange and voice/accent when multiple people are visible, and the natural sound. Describe all actions at natural real-time speed and avoid slow-motion wording (slowly, lingering, unhurried, lagging). Keep it physically believable and finishable in one clip. Keep everyone's identity, outfit, and setting consistent with the opening frame; add no new characters and never jump to another scene.`

// cameraMoves are the camera moves a camera idea must name.
var cameraMoves = []string{"push in", "push-in", "pushes in", "dolly", "dollies", "pull back", "pull-back", "pulls back", "pull out",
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
