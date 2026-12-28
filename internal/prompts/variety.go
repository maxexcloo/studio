package prompts

import (
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"unicode"
)

// An Axis is one open visual choice Studio draws in code, so the writer doesn't settle on its
// favourites.
type Axis struct {
	Name   string
	Values []string
}

// The axes new prompts draw from; every person in one is an adult. Dream learns how each value keeps, so a value's words stay as
// they are once used.
var (
	Subjects = Axis{"subject", []string{
		"an adult at work at their craft", "a group of adult friends sharing one moment", "an animal in its element", "an adult absorbed in a pastime",
		"an elderly person with a lifetime in their hands", "a crowd of adults seen as one shape", "a still life of everyday objects",
		"a building or interior with no one in it", "a vehicle or machine in use", "a landscape shaped by weather",
		"a creature from folklore", "two adult strangers meeting", "adults making or sharing food", "an adult performer mid-performance",
	}}
	// Expressions are a face and a small gesture with it, balanced across neutral, quiet, intense
	// and restrained warm registers.
	Expressions = Axis{"expression", []string{
		"a calm, unsmiling gaze", "a neutral, relaxed face at rest", "a quiet, absorbed look of concentration",
		"a cool, guarded expression", "a tired, heavy-lidded stillness", "a serious, steady look",
		"a slightly parted-lip pause mid-thought", "a distant, unreadable expression", "a tense, watchful look",
		"a composed, poised expression", "a wistful, subdued look", "a candid, caught-off-guard neutrality",
		"a determined look, jaw set", "a curious head tilt, eyes narrowed with interest",
		"a relieved exhale, eyes briefly closed", "a startled look, caught off guard",
		"a dreamy, faraway look, chin resting on a hand", "a thoughtful look, brow lightly knitted", "a confident look, chin slightly raised",
		"a soft, tender look at something held", "a quiet, private half-smile", "a brief amused glance",
		"eyes crinkled in an unforced laugh", "a warm, relaxed expression", "a wry smirk", "a subtle satisfied look",
	}}
	// Gazes are where a person looks, which decides how the picture meets whoever sees it.
	Gazes = Axis{"gaze", []string{
		"looking straight into the camera", "glancing back at the camera over a shoulder", "meeting the camera's eye mid-action",
		"looking at someone just out of frame", "eyes on what their hands are doing", "looking off into the distance",
		"eyes closed", "looking up toward the light",
	}}
	Lighting = Axis{"lighting", []string{
		"golden-hour sunlight", "blue-hour twilight", "neon light at night", "soft overcast daylight",
		"hard midday sun with crisp shadows", "candlelight or firelight", "strong rim light that outlines the subject",
		"direct on-camera flash at night", "dappled light through leaves", "a single bare bulb overhead", "low winter sun through a window",
		"the glow of a screen in a dark room", "fog-diffused streetlights", "fluorescent tubes with a green cast",
		"storm light under dark clouds", "light bouncing up off water",
	}}
	Media = Axis{"lens or medium", []string{
		"a photograph", "a cinematic film still", "a black-and-white photograph", "a fine-art analog photograph with film grain",
		"an oil or acrylic painting", "a watercolor or gouache illustration", "a 3D render", "an anime illustration",
		"a screen-print or risograph poster", "a linocut or woodcut print", "a paper-cut diorama",
		"a needle-felted or clay miniature", "isometric pixel art", "late-1980s hand-drawn cel animation", "a mixed-media collage",
	}}
	Palettes = Axis{"palette", []string{
		"a two-color palette", "muted, faded analog tones", "a saturated complementary color pair", "monochrome with one accent color",
	}}
	// A mood's name says how it is used, as writers otherwise copy its words into the prompt.
	Moods = Axis{"mood, shown rather than named", []string{
		"quiet and tender", "warm and unguarded", "tense, about to happen", "restrained and still", "melancholy and still",
		"eerie and uncanny", "cozy and intimate", "dreamlike", "gritty and urgent",
	}}
	Compositions = Axis{"composition", []string{
		"a wide view that sets the subject in its surroundings", "a close-up", "an overhead view", "a low angle looking up",
		"a silhouette against the light", "an off-center subject with generous negative space", "a medium shot at eye level",
		"a view through a foreground frame, such as a doorway, window or foliage", "a full-length view from across the room or street",
		"a tight crop on the hands and what they hold", "a view from behind, over the subject's shoulder", "a reflection in a mirror, window or puddle",
		"a profile view against a plain background", "a high angle looking down from a balcony or stairs",
		"a subject small in a large space", "a tilted, off-balance frame caught in motion",
	}}
)

// Cues are a line of drawn choices for each of n prompts: each axis gives every prompt a
// different value while any are left.
func Cues(rng *rand.Rand, n int, axes ...Axis) []string {
	orders := make([][]int, len(axes))
	for i, axis := range axes {
		orders[i] = rng.Perm(len(axis.Values))
	}
	out := make([]string, n)
	for i := range n {
		parts := make([]string, len(axes))
		for j, axis := range axes {
			parts[j] = axis.Name + ": " + axis.Values[orders[j][i%len(orders[j])]]
		}
		out[i] = strings.Join(parts, "; ")
	}
	return out
}

// Numbered is lines as a numbered list, for a writer that gives each line one prompt.
func Numbered(lines []string) string {
	out := make([]string, len(lines))
	for i, line := range lines {
		out[i] = fmt.Sprintf("%d. %s", i+1, line)
	}
	return strings.Join(out, "\n")
}

// Sample is up to n of items drawn at random, in their order, so a long list rotates.
func Sample[T any](rng *rand.Rand, items []T, n int) []T {
	if len(items) <= n {
		return items
	}
	picked := map[int]bool{}
	for _, i := range rng.Perm(len(items))[:n] {
		picked[i] = true
	}
	out := make([]T, 0, n)
	for i, item := range items {
		if picked[i] {
			out = append(out, item)
		}
	}
	return out
}

// Plan asks a writer to pick distinct concepts before writing their prompts.
func Plan(n int) string {
	return fmt.Sprintf(`First plan: in "plan", name %d concepts in a few words each, every one a clearly different subject or role, setting, action, camera distance, lighting and opening structure from the others. Then write a prompt for each concept, in order.`, n)
}

// Overlap is how alike two prompts are, as the Jaccard similarity of their content words other
// than base's, so variations of one prompt compare by what they change.
func Overlap(a, b, base string) float64 {
	skip := contentWords(base)
	x, y := contentWords(a), contentWords(b)
	for w := range skip {
		delete(x, w)
		delete(y, w)
	}
	if base == "" && (len(x) < 6 || len(y) < 6) {
		return 0
	}
	if len(x) == 0 && len(y) == 0 {
		return 1
	}
	shared := 0
	for w := range x {
		if y[w] {
			shared++
		}
	}
	return float64(shared) / float64(len(x)+len(y)-shared)
}

// Added is how many content words text has that base doesn't.
func Added(text, base string) int {
	words, known := contentWords(text), contentWords(base)
	n := 0
	for w := range words {
		if !known[w] {
			n++
		}
	}
	return n
}

// passingWords say little of what a picture shows, so an idea and a prompt sharing one says nothing.
var passingWords = map[string]bool{
	"adult": true, "aged": true, "elderly": true, "female": true, "holding": true, "into": true, "large": true, "male": true,
	"man": true, "middle": true, "old": true, "older": true, "over": true, "people": true, "person": true, "same": true,
	"sitting": true, "small": true, "standing": true, "that": true, "through": true, "under": true, "wearing": true, "while": true,
	"who": true, "woman": true, "year": true, "years": true, "young": true, "younger": true,
}

// TakesUp reports whether a prompt written from an idea of what request asks for shows any of it: by
// the words of the idea that the request doesn't have, in any form. It is lenient, as a writer may use other
// words for the same thing, so false means the prompt plainly passed the idea over.
func TakesUp(prompt, idea, request string) bool {
	telling := tellingWords(idea, request)
	// Too few words to tell a synonym from another idea.
	if len(telling) < 3 {
		return true
	}
	// One word in eight is enough, so a prompt in other words throughout still passes on a single one.
	return sharedWords(telling, contentWords(prompt))*8 >= len(telling)
}

// LeastAlike are the positions, in order, of the n ideas of what request asks for that share the
// fewest telling words with any one of recent and any one of each other, the earlier of two that tie.
func LeastAlike(ideas, recent []string, request string, n int) []int {
	made := make([]map[string]bool, len(recent))
	for i, text := range recent {
		made[i] = contentWords(text)
	}
	// Against recent work the request's own words don't count, as any idea of it has them. Between
	// ideas they do, so of a cat, a dog and another cat asked for by name the dog is kept.
	words, before, beside := make([]map[string]bool, len(ideas)), make([]int, len(ideas)), make([]int, len(ideas))
	for i, idea := range ideas {
		words[i] = tellingWords(idea, "")
		telling := tellingWords(idea, request)
		for _, other := range made {
			before[i] = max(before[i], sharedWords(telling, other))
		}
	}
	var picked []int
	for len(picked) < min(n, len(ideas)) {
		best := -1
		for i := range ideas {
			if !slices.Contains(picked, i) && (best < 0 || before[i]+beside[i] < before[best]+beside[best]) {
				best = i
			}
		}
		picked = append(picked, best)
		for i := range ideas {
			beside[i] = max(beside[i], sharedWords(words[i], words[best]))
		}
	}
	slices.Sort(picked)
	return picked
}

// tellingWords are the content words of an idea that say what it shows and that request doesn't have
// in any form.
func tellingWords(idea, request string) map[string]bool {
	words, asked := contentWords(idea), contentWords(request)
	maps.DeleteFunc(words, func(word string, _ bool) bool { return passingWords[word] || hasForm(asked, word) })
	return words
}

// sharedWords counts the words that others have in any form.
func sharedWords(words, others map[string]bool) int {
	n := 0
	for word := range words {
		if hasForm(others, word) {
			n++
		}
	}
	return n
}

// hasForm reports whether words has word in any form.
func hasForm(words map[string]bool, word string) bool {
	for other := range words {
		if sameStem(word, other) {
			return true
		}
	}
	return false
}

// sameStem reports whether two words look like forms of one, such as "welder" and "welding".
func sameStem(a, b string) bool {
	x, y := []rune(a), []rune(b)
	if len(x) > len(y) {
		x, y = y, x
	}
	if len(x) < 4 {
		return len(y)-len(x) <= 2 && strings.HasPrefix(string(y), string(x))
	}
	return string(x[:4]) == string(y[:4])
}

var commonWords = map[string]bool{
	"a": true, "an": true, "the": true, "and": true, "or": true, "in": true, "on": true, "at": true,
	"to": true, "of": true, "with": true, "for": true, "from": true, "by": true, "as": true, "is": true,
	"are": true, "her": true, "his": true, "their": true, "its": true, "she": true, "he": true, "they": true,
	"photo": true, "photograph": true, "image": true, "shot": true, "light": true, "lighting": true,
}

// contentWords are text's lowercase words of three letters or more, other than common ones.
func contentWords(text string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }) {
		if len(w) > 2 && !commonWords[w] {
			out[w] = true
		}
	}
	return out
}
