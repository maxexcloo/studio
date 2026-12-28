package chat

import (
	"context"
	"fmt"
	"math/rand/v2"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// A motionKind is one kind of motion idea; surprise says it turns on something unexpected.
type motionKind struct {
	id, text string
	surprise bool
}

// motionKinds are the kinds of motion idea Studio draws a menu's six from, so one image doesn't
// always get the same set.
var motionKinds = []motionKind{
	{"arrival", "someone or something that belongs here bursts in and changes what was going on", true},
	{"chain", "one small accident sets off the next, each through a physical cause", true},
	{"reveal", "something hidden comes into view and changes what the scene means", true},
	{"twist", "a mishap, discovery or change of plan turns the moment around", true},
	{"action", "a bold task or feat carried through with the props and surroundings", false},
	{"atmosphere", "weather, light or a crowd shifts and the people respond; the only calm kind", false},
	{"camera", "someone sets off through the place and a striking camera move travels with them", false},
	{"chase", "a race or a pursuit of someone, an animal or a thing getting away", false},
	{"contest", "a game, dare or struggle that somebody visibly wins", false},
	{"dialogue", "people visible together trade a short line that sets off an action", false},
}

const (
	motionIdeasCount = 6
	// fewestIdeas is as few usable ideas as a menu takes without asking for more.
	fewestIdeas = 4
	// surprises is how many of a menu's ideas are of a surprising kind, at least.
	surprises = 2
)

// drawKinds draws the kinds of a menu's ideas, the surprising ones first.
func drawKinds(rng *rand.Rand) []motionKind {
	kinds := slices.Clone(motionKinds)
	rng.Shuffle(len(kinds), func(i, j int) { kinds[i], kinds[j] = kinds[j], kinds[i] })
	slices.SortStableFunc(kinds, func(a, b motionKind) int {
		if a.surprise == b.surprise {
			return 0
		} else if a.surprise {
			return -1
		}
		return 1
	})
	rest := kinds[surprises:]
	rng.Shuffle(len(rest), func(i, j int) { rest[i], rest[j] = rest[j], rest[i] })
	return kinds[:motionIdeasCount]
}

// motionAsk is what one menu's motion ideas are asked for with, and checked against.
type motionAsk struct {
	kinds []motionKind
	// seconds is the clip's length, and cuts says its model and length hold more than one shot.
	seconds float64
	cuts    bool
	// shown are ideas the account's menus lately held, and clips what its latest videos show.
	shown []nextStep
	clips []string
}

// motionAsk draws a menu's kinds and paces its ideas to the clip the account's Animate menu makes.
func (s *service) motionAsk(ctx context.Context, a store.Account, key savedKey) *motionAsk {
	ask := &motionAsk{kinds: drawKinds(seeded()), seconds: 5, shown: s.saved.ideas(key), clips: s.recentMotions(ctx, a.ID)}
	if s.Queue == nil || s.Radiance == nil {
		return ask
	}
	model, _, err := tools.PickModel(ctx, s.Services, a, "video", "")
	if err != nil {
		return ask
	}
	work, _, err := s.Store.Work(ctx)
	if err != nil {
		return ask
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return ask
	}
	if chosen := work.For(prefs).VideoSeconds; chosen > 0 {
		ask.seconds = float64(chosen)
	} else if usual, err := s.defaultSeconds(ctx, a, model); err == nil && usual > 0 {
		ask.seconds = usual
	}
	if models, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
		// H3 alone is known to cut between shots within one clip.
		ask.cuts = slices.Contains(radiance.Kin(models, model), motion.H3Family) && motion.Shots(ask.seconds) > 2
	}
	return ask
}

// count words how many beats each idea holds.
func (m *motionAsk) count() string {
	least, most := motion.Beats(m.seconds)
	if least == most {
		return strconv.Itoa(least)
	}
	return fmt.Sprintf("%d or %d", least, most)
}

// instruction asks for a menu's motion ideas: small scenes grounded in the image.
func (m *motionAsk) instruction() string {
	take := "The clip is one continuous take in real time."
	if m.cuts {
		take = "It may cut once to a new angle on the same action, in real time."
	}
	lines := []string{
		fmt.Sprintf(`Under "motion", suggest %d ideas for a %s second video clip with natural sound that opens on this image as its first frame. Each is a small scene in which things happen:`,
			motionIdeasCount, strconv.FormatFloat(m.seconds, 'f', -1, 64)),
		`- "beats": ` + m.count() + ` in time order, each one present-tense sentence of 8 to 16 words showing one clear event. The first starts something, each next one happens because of it, and the last leaves things visibly different from the opening. An event takes 2 to 3 seconds to see, so never pack two into a beat.`,
		"- Move people and animals through the place, use its props, and let the world act back: wind, animals, a crowd, something falling, opening, spilling or arriving. A pose, a glance or a camera move is not an event.",
		"- Keep everyone's identity, build and outfit, and the place, style and light. Whatever comes in must belong there and suit the mood. Only people visible together speak, to each other, in quotation marks.",
		`- "camera": one sentence starting "The camera" that names one move following the action. ` + take,
		"Use these kinds, one idea each. Where one can't fit this picture, swap in another of " + strings.Join(kindIDs(motionKinds), ", ") + "; never use a kind twice:",
	}
	for _, kind := range m.kinds {
		lines = append(lines, `- "`+kind.id+`": `+kind.text+".")
	}
	lines = append(lines, "An example, for a picture of a baker carrying a tray of rolls out of a shop:\n"+
		`{"approach": "chain", "label": "Rolls Down the Steps", "brief": "Terrier grabs one", "beats": ["The baker's elbow clips the doorframe and the tray tips.", "Rolls bounce down the steps and she lunges after them.", "A terrier darts in, snatches one and trots off with it."], "camera": "The camera tracks down the steps beside the tumbling rolls."}`)
	if len(m.clips) > 0 {
		lines = append(lines, "The person's latest clips, as data; make different things happen:")
		for _, clip := range m.clips[:min(4, len(m.clips))] {
			lines = append(lines, "- "+menuText(clip, 120))
		}
	}
	return strings.Join(lines, "\n")
}

func kindIDs(kinds []motionKind) []string {
	ids := make([]string, len(kinds))
	for i, kind := range kinds {
		ids[i] = kind.id
	}
	return ids
}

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

// motionIdea is a next-steps motion idea as the writer returns it: its kind, what happens beat by
// beat, and the camera that follows it.
type motionIdea struct {
	Approach string   `json:"approach"`
	Label    string   `json:"label"`
	Brief    string   `json:"brief"`
	Beats    []string `json:"beats"`
	Camera   string   `json:"camera"`
}

// step is the idea as the menu offers it, its beats in order and then its camera as the request.
func (i motionIdea) step() nextStep {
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
	return nextStep{Label: menuText(i.Label, 40), Brief: menuText(i.Brief, 34), Request: menuText(strings.Join(request, " "), 1200)}
}

// cameraBeat opens a beat that only moves the camera.
var cameraBeat = regexp.MustCompile(`(?i)^\s*(?:the |a )?(?:camera|view|shot|frame|lens)\b`)

// events is how many different things happen in an idea, leaving out beats that move the camera or
// say another again.
func (i motionIdea) events() int {
	var kept []string
	for _, beat := range i.Beats {
		if strings.TrimSpace(beat) != "" && !cameraBeat.MatchString(beat) &&
			!slices.ContainsFunc(kept, func(other string) bool { return overlap(other, beat, nil) >= sameIdea }) {
			kept = append(kept, beat)
		}
	}
	return len(kept)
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
	return slices.Contains(kindIDs(motionKinds), approach)
}

// keep is a reply's usable ideas, one of each kind, and the kinds they use: scenes of several events
// that fit the clip and repeat neither one another nor what the account has lately seen or made.
func (m *motionAsk) keep(ideas []motionIdea) (kept []nextStep, used []string) {
	_, most := motion.Beats(m.seconds)
	had := slices.Clone(m.shown)
	for _, clip := range m.clips {
		had = append(had, nextStep{Request: clip})
	}
	for _, idea := range ideas {
		kind, step := strings.ToLower(strings.TrimSpace(idea.Approach)), idea.step()
		if len(kept) == motionIdeasCount || step.Label == "" || slices.Contains(used, kind) || !fitsApproach(kind, step.Request) ||
			idea.events() < 2 || len(idea.Beats) > most ||
			slices.ContainsFunc(had, func(other nextStep) bool {
				return prompts.MenuKey(other.Label) == prompts.MenuKey(step.Label) || overlap(other.Request, step.Request, nil) >= sameIdea
			}) {
			continue
		}
		kept, used, had = append(kept, step), append(used, kind), append(had, step)
	}
	return kept, used
}

// more asks for the ideas a reply left short, of the kinds it hasn't used.
func (m *motionAsk) more(used []string) string {
	left := slices.DeleteFunc(kindIDs(motionKinds), func(id string) bool { return slices.Contains(used, id) })
	return fmt.Sprintf("Only %d of your ideas can be used: the others hold a single event or too many, only move the camera, or repeat an idea or kind. Write %d new ones with %s beats each, every one a different kind from: %s.",
		len(used), motionIdeasCount-len(used), m.count(), strings.Join(left, ", "))
}
