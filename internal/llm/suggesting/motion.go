package suggesting

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/wording"
)

// MotionShown is how many motion ideas a menu shows, chosen from motionAsked.
const (
	MotionShown = 6
	motionAsked = 3 * MotionShown
)

// Motion is what one menu's motion ideas are asked for with, and checked against.
type Motion struct {
	// Silent is a model that makes no sound.
	Silent bool
	// Extends is a clip carried on from its last frame, rather than an image brought to life.
	Extends bool
	// Seconds is the clip's length, and Cuts says its model and length hold more than one shot.
	Seconds float64
	Cuts    bool
	// Shown are ideas the account's menus lately held, and Clips what its latest videos show, which
	// Keep checks the ideas against.
	Shown []Step
	Clips []string
}

// count words how many beats each idea holds.
func (m *Motion) count() string {
	least, most := motion.Beats(m.Seconds)
	if least > 1 {
		return fmt.Sprintf("%d to %d", least, most)
	}
	return fmt.Sprintf("up to %d", most)
}

// instruction asks for a menu's motion ideas: small scenes grounded in the image.
func (m *Motion) instruction() string {
	take := "The clip is one continuous take in real time."
	if m.Cuts {
		take = "It may cut once to a new angle on the same action, in real time."
	}
	sound, speech := " with natural sound", motion.Speaking+" Put the words in quotation marks."
	if m.Silent {
		sound, speech = "", "The clip has no sound, so nobody speaks."
	}
	opens := "opens on this image as its first frame"
	if m.Extends {
		opens = "carries on from this one's last frame, without repeating what it already showed"
	}
	return strings.Join([]string{
		fmt.Sprintf(`Under "motion", name %d ideas for a %s second video clip%s that %s; Studio shows the person the %d that differ most. Each is a small scene in which something happens, played at the picture's own register, from quiet to wild:`,
			motionAsked, strconv.FormatFloat(m.Seconds, 'f', -1, 64), sound, opens, MotionShown),
		`- "beats": ` + m.count() + ` in time order, each one present-tense sentence of 8 to 16 words showing one clear event, which takes 2 to 3 seconds to see. Each happens because of the one before, and one that fills the clip is as good as several. A glance can be one where it means something here; a camera move alone never is.`,
		"- Everyone's look and outfit, the place, style and light stay. Whoever comes in is an adult or an animal who belongs there. " + speech,
		`- "camera": one sentence starting "The camera" that says how it follows this action. ` + take,
		"- Make the ideas differ in what happens and how it is told, not only in detail.",
	}, "\n")
}

// quotes reports whether text quotes a spoken line.
func quotes(text string) bool {
	return strings.Count(text, `"`) >= 2 || strings.Contains(text, "“") || h3.Speaks(text)
}

// overlap is the share of two texts' distinct content words they have in common (Jaccard).
func overlap(a, b string) float64 {
	set := func(text string) map[string]bool {
		out := map[string]bool{}
		for _, word := range wording.Words(text) {
			if !wording.MinorWords[word] {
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

// Alike reports whether two motion ideas' requests are paraphrases of one.
func Alike(a, b string) bool { return overlap(a, b) >= sameIdea }

// MotionIdea is a next-steps motion idea as the writer returns it: what happens beat by beat, and the
// camera that follows it.
type MotionIdea struct {
	Label  string   `json:"label"`
	Brief  string   `json:"brief"`
	Beats  []string `json:"beats"`
	Camera string   `json:"camera"`
}

// Step is the idea as the menu offers it, its beats in order and then its camera as the request.
func (i MotionIdea) Step() Step {
	var request []string
	for _, line := range append(slices.Clone(i.Beats), i.Camera) {
		if line = strings.TrimSpace(line); line == "" {
			continue
		}
		if !strings.ContainsAny(line[len(line)-1:], `.!?"`) && !strings.HasSuffix(line, "”") {
			line += "."
		}
		request = append(request, line)
	}
	return Step{Label: prompts.MenuText(i.Label, 40), Brief: Brief(i.Brief), Request: prompts.MenuText(strings.Join(request, " "), 1200)}
}

// cameraBeat opens a beat that only moves the camera.
var cameraBeat = regexp.MustCompile(`(?i)^\s*(?:the |a )?(?:camera|view|shot|frame|lens)\b`)

// happens reports whether a beat holds something that isn't the camera's move.
func (i MotionIdea) happens() bool {
	return slices.ContainsFunc(i.Beats, func(beat string) bool { return strings.TrimSpace(beat) != "" && !cameraBeat.MatchString(beat) })
}

// onlyFilms reports whether an idea has beats, and all of them only move the camera.
func (i MotionIdea) onlyFilms() bool {
	return !i.happens() && strings.TrimSpace(strings.Join(i.Beats, "")) != ""
}

// Fits reports whether an idea works as a clip: something happens that isn't the camera's move, a camera
// goes with it, and nobody speaks in a silent one. How quiet it is, how many beats it takes and whom
// anyone looks at are the idea's own.
func (i MotionIdea) Fits(silent bool) bool {
	return i.happens() && strings.TrimSpace(i.Camera) != "" && !(silent && quotes(i.Step().Request))
}

// Keep is the usable ideas: scenes that fit the clip and repeat neither one another
// nor what the account has lately seen or made.
func (m *Motion) Keep(ideas []MotionIdea) (kept []Step) {
	_, most := motion.Beats(m.Seconds)
	had := slices.Clone(m.Shown)
	for _, clip := range m.Clips {
		had = append(had, Step{Request: clip})
	}
	for _, idea := range ideas {
		step := idea.Step()
		if step.Label == "" || !idea.Fits(m.Silent) || len(idea.Beats) > most ||
			slices.ContainsFunc(had, func(other Step) bool {
				return prompts.MenuKey(other.Label) == prompts.MenuKey(step.Label) || Alike(other.Request, step.Request)
			}) {
			continue
		}
		kept, had = append(kept, step), append(had, step)
	}
	return kept
}

// more asks for the ideas a reply left short of a menu, of which usable can be used.
func (m *Motion) more(usable int) string {
	return fmt.Sprintf("Only %d of your ideas can be used: the others hold too many events, only move the camera or say nothing of it, have someone speak in a clip without sound, or repeat an idea. Write %d new ones with %s beats each.",
		usable, MotionShown-usable, m.count())
}
