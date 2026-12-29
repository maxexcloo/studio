package assistant

import (
	"cmp"
	"context"
	"encoding/json"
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

// A motionKind is one kind of motion idea. speaks is one whose people must say something, and camera
// the move its technique is, where that is its point.
type motionKind struct {
	id, text string
	speaks   bool
	camera   string
}

// motionSlots are the parts of a menu of motion ideas, each with the kinds that can fill it, so
// every menu is a spread and no two of one picture come out the same. The first fills two ideas.
var motionSlots = [][]motionKind{
	{
		{id: "arrival", text: "someone or something that belongs here bursts in and changes what was going on"},
		{id: "chain", text: "one small accident sets off the next, each through a physical cause"},
		{id: "reveal", text: "something hidden is yanked, dug or blown into view, and they have to deal with it"},
		{id: "twist", text: "a mishap or a sudden change of plan sends everyone scrambling"},
	},
	{
		{id: "conversation", text: "two people trade a short line each about what is in front of them, and it sets off an action", speaks: true},
		{id: "interaction", text: "two of them tussle over one thing: tossing, snatching, hauling, helping or tricking each other out of it"},
	},
	{
		{id: "point-of-view", text: "we see it through someone's eyes as their hands grab, open, climb or build something", camera: "a point-of-view shot through someone's eyes"},
		{id: "focus", text: "an action up close sets off another further back, and the focus follows from the first to the second", camera: "a rack focus between the foreground and the background"},
		{id: "travel", text: "someone sets off through the place and the camera travels with them, past what is in the way", camera: "a gliding follow from behind, through the space"},
		{id: "camera-reveal", text: "the camera swings out from cover onto something already crashing, charging or spilling through the scene", camera: "a move out from behind something close to the lens"},
		{id: "match", text: "one movement sets off its match: a swing, spin or splash in one thing starts the same in another", camera: "a move that swings from the first thing to the one it matches"},
	},
	{
		{id: "action", text: "a bold feat carried through with the props and surroundings"},
		{id: "chase", text: "a race or a pursuit of someone, an animal or a thing getting away"},
		{id: "contest", text: "a game, dare or struggle that somebody visibly wins"},
	},
	{
		{id: "comic", text: "a joke told in actions, with good timing"},
		{id: "tense", text: "a near miss: something tips, snaps or breaks loose, and they stop it with no time to spare"},
		{id: "atmosphere", text: "wind, rain, water or a blackout slams into the place, and everyone grabs, runs or holds on"},
		{id: "vlog", text: "someone talks to the viewer on the move, holding the camera, and tries out what they show", speaks: true, camera: "a handheld shot at arm's length"},
		{id: "interview", text: "someone with a microphone asks one question and gets a funny or honest answer, acted out with what is at hand", speaks: true},
		{id: "trend", text: "a short, sharp routine performed to the camera, with a beat to move to"},
		{id: "satisfying", text: "crisp close-ups of textures and sounds: a slice, a pour, a perfect fit", camera: "a close, low move along the surface"},
		{id: "alive", text: "things in the scene start moving with a mind of their own"},
	},
}

const (
	motionIdeasCount = 6
	// surprises is how many of a menu's ideas come from the first slot.
	surprises = 2
)

// slotSize is how many ideas a slot fills.
func slotSize(slot int) int {
	if slot == 0 {
		return surprises
	}
	return 1
}

// slotOf is the slot a kind fills, or -1.
func slotOf(kind string) int {
	return slices.IndexFunc(motionSlots, func(kinds []motionKind) bool { return slices.Contains(kindIDs(kinds), kind) })
}

// drawKinds draws the kinds of a menu's ideas, slot by slot, taking those the picture's last menu
// held only where its slot has no others. Without sound nobody has to speak.
func drawKinds(rng *rand.Rand, last []string, sound bool) []motionKind {
	var out []motionKind
	for slot, kinds := range motionSlots {
		left := slices.DeleteFunc(slices.Clone(kinds), func(k motionKind) bool { return k.speaks && !sound })
		rng.Shuffle(len(left), func(i, j int) { left[i], left[j] = left[j], left[i] })
		slices.SortStableFunc(left, func(a, b motionKind) int {
			rank := func(k motionKind) int {
				if slices.Contains(last, k.id) {
					return 1
				}
				return 0
			}
			return rank(a) - rank(b)
		})
		out = append(out, left[:slotSize(slot)]...)
	}
	return out
}

// motionAsk is what one menu's motion ideas are asked for with, and checked against.
type motionAsk struct {
	kinds []motionKind
	// cameras are each idea's drawn camera move, and silent a model that makes no sound.
	cameras []string
	silent  bool
	// seconds is the clip's length, and cuts says its model and length hold more than one shot.
	seconds float64
	cuts    bool
	// shown are ideas the account's menus lately held, and clips what its latest videos show, which
	// keep checks the ideas against.
	shown []NextStep
	clips []string
}

// newMotionAsk draws a menu's kinds and a different camera move for each.
func newMotionAsk(rng *rand.Rand, last []string, seconds float64, sound bool) *motionAsk {
	ask := &motionAsk{kinds: drawKinds(rng, last, sound), seconds: seconds, silent: !sound}
	moves := slices.DeleteFunc(slices.Clone(motion.Cameras), func(move string) bool {
		// A technique's own move, and one that never moves, are nobody else's.
		return strings.Contains(move, "point-of-view") || strings.Contains(move, "rack focus") || strings.Contains(move, "Steadicam") || strings.Contains(move, "locked-off")
	})
	rng.Shuffle(len(moves), func(i, j int) { moves[i], moves[j] = moves[j], moves[i] })
	for i, kind := range ask.kinds {
		ask.cameras = append(ask.cameras, cmp.Or(kind.camera, moves[i]))
	}
	return ask
}

// motionAsk paces a menu's ideas to the clip the account's Animate menu makes, and draws them apart
// from the menu's last ones.
func (s *Service) motionAsk(ctx context.Context, a store.Account, key savedKey) *motionAsk {
	var last []string
	s.recall(ctx, key)
	before, _ := s.saved.get(key)
	for _, step := range before.Motion {
		last = append(last, step.kind)
	}
	seconds, sound, cuts := float64(animatedSeconds), true, false
	if s.Queue != nil && s.Radiance != nil {
		if video, err := tools.ResolveModel(ctx, s.Services, a, tools.RoleVideo, ""); err == nil {
			model := video.Model
			if models, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
				if video, err := s.Generation(ctx, models, model); err == nil {
					sound = video.Audio
					if usual, err := s.clipSeconds(ctx, a, video, model); err == nil && usual > 0 {
						seconds = usual
					}
				}
				cuts = motion.Cuts(radiance.Kin(models, model)[0], seconds)
			}
		}
	}
	ask := newMotionAsk(Seeded(), last, seconds, sound)
	ask.cuts, ask.shown, ask.clips = cuts, s.saved.ideas(key), s.recentMotions(ctx, a.ID)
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
	sound, speech := " with natural sound", "Only people in frame together speak, to each other, in quotation marks, about something in this picture and never small talk; in a vlog they speak to the viewer."
	if m.silent {
		sound, speech = "", "The clip has no sound, so nobody speaks."
	}
	_, most := motion.Beats(m.seconds)
	example := []string{"The baker's elbow clips the doorframe and the tray tips.", "Rolls bounce down the steps and she lunges after them.", "A terrier darts in, snatches one and trots off with it."}
	if most < len(example) {
		example = []string{"The baker's tray tips and rolls bounce down the steps.", "A terrier darts in, snatches one and trots off with it."}
	}
	shown, _ := json.Marshal(example)
	lines := []string{
		fmt.Sprintf(`Under "motion", suggest %d ideas for a %s second video clip%s that opens on this image as its first frame. Each is a small scene in which things happen:`,
			motionIdeasCount, strconv.FormatFloat(m.seconds, 'f', -1, 64), sound),
		`- "beats": ` + m.count() + ` in time order, each one present-tense sentence of 8 to 16 words showing one clear event. The first starts something, each next one happens because of it, and the last leaves things visibly different from the opening. An event takes 2 to 3 seconds to see, so never pack two into a beat.`,
		"- Move people and animals through the place, use its props, let them deal with one another, and let the world act back: wind, animals, a crowd, something falling, opening, spilling or arriving. A pose, a glance, a turn, a smile, a change of expression or a camera move is not an event, so never suggest someone only standing, turning, looking, waiting or smiling at the camera.",
		"- Keep everyone's identity, build and outfit, and the place, style and light. Whatever comes in must belong there. Never add a child. " + speech,
		`- "camera": one sentence starting "The camera" that uses the move given with the idea's kind, fitted to its action; choose another only where the picture rules it out, and never use one move twice. Where the technique is the point, name it in the "brief". ` + take,
		"- Everything moves at brisk, real-time speed from the first frame: never write slow, slowly, gradually or lingers.",
		"Use these kinds, one idea each, in this order. Where one can't fit this picture, swap in another of its own line's alternatives; never use a kind twice:",
	}
	for i, kind := range m.kinds {
		others := slices.DeleteFunc(slices.Clone(motionSlots[slotOf(kind.id)]), func(k motionKind) bool {
			return k.speaks && m.silent || slices.ContainsFunc(m.kinds, func(used motionKind) bool { return used.id == k.id })
		})
		line := `- "` + kind.id + `": ` + kind.text + "."
		if i < len(m.cameras) {
			line += " Camera: " + m.cameras[i] + "."
		}
		lines = append(lines, line+" Or: "+strings.Join(kindIDs(others), ", ")+".")
	}
	lines = append(lines, "For conversation or interaction with one person in the picture, an adult who belongs there comes in; with nobody, use its animals or objects.",
		"An example, for a picture of a baker carrying a tray of rolls out of a shop:\n"+
			`{"approach": "chain", "label": "Rolls Down the Steps", "brief": "Terrier grabs one", "beats": `+string(shown)+`, "camera": "The camera tracks down the steps beside the tumbling rolls."}`)
	return strings.Join(lines, "\n")
}

func kindIDs(kinds []motionKind) []string {
	ids := make([]string, len(kinds))
	for i, kind := range kinds {
		ids[i] = kind.id
	}
	return ids
}

// Words are text's lowercase words.
func Words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '-'
	})
}

// quotes reports whether text quotes a spoken line.
func quotes(text string) bool {
	return strings.Count(text, `"`) >= 2 || strings.Contains(text, "“") || strings.Contains(text, "<d>")
}

// MinorWords carry no idea of their own, so two ideas sharing them still differ.
var MinorWords = map[string]bool{"a": true, "an": true, "and": true, "as": true, "at": true, "her": true, "his": true,
	"in": true, "into": true, "is": true, "it": true, "its": true, "of": true, "on": true, "the": true, "their": true,
	"then": true, "to": true, "with": true, "while": true, "from": true, "by": true, "over": true, "up": true,
	"camera": true, "shot": true, "cuts": true, "cut": true, "close-up": true}

// Overlap is the share of two texts' distinct content words they have in common (Jaccard), leaving
// out the words to ignore.
func Overlap(a, b string, ignore map[string]bool) float64 {
	set := func(text string) map[string]bool {
		out := map[string]bool{}
		for _, word := range Words(text) {
			if !MinorWords[word] && !ignore[word] {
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
func (i motionIdea) step() NextStep {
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
	return NextStep{Label: MenuText(i.Label, 40), Brief: MenuText(i.Brief, 34), Request: MenuText(strings.Join(request, " "), 1200)}
}

// cameraBeat opens a beat that only moves the camera.
var cameraBeat = regexp.MustCompile(`(?i)^\s*(?:the |a )?(?:camera|view|shot|frame|lens)\b`)

// events is how many different things happen in an idea, leaving out beats that move the camera,
// say another again or have someone only stand, turn, look or wait.
func (i motionIdea) events() int {
	var kept []string
	for _, beat := range i.Beats {
		if strings.TrimSpace(beat) != "" && !cameraBeat.MatchString(beat) && !idles(beat) &&
			!slices.ContainsFunc(kept, func(other string) bool { return Overlap(other, beat, nil) >= sameIdea }) {
			kept = append(kept, beat)
		}
	}
	return len(kept)
}

// slowIdea is slow wording beside what a finished prompt refuses (motion.Slow).
var slowIdea = regexp.MustCompile(`(?i)\bslow(?:ly)?\b`)

var (
	// idleVerb is what someone does while nothing happens. A turn is one only of themselves: turning a
	// crank is an event.
	idleVerb = regexp.MustCompile(`(?i)\b(?:(?:sit|wait|pause|hesitate|pose|smile|grin|nod|blink|breathe|gaze|stare|glance|look|watch|think|realize|notice|wonder)s?\b|watches\b|stands?(?: (?:still|there|motionless|quietly|alone|tall|at|in|on|by|beside|near|under|before|facing)\b|\W*$)|leans? (?:in|back|against)\b|turns?(?: (?:around|round|away|back|to|toward|towards|(?:her|his|their|its) (?:head|face|body|gaze|eyes|shoulders))\b|\W*$)|expression (?:changes|shifts|softens)\b)`)
	// clauses divides a beat into the things it says happen.
	clauses = regexp.MustCompile(`(?i)[,;.:]|\b(?:and|as|before|then|until|when|while)\b`)
	// atViewer is a look or pose for the viewer, which only a kind played to them may hold.
	atViewer = regexp.MustCompile(`(?i)\b(?:gazes?|grins?|looks?|poses?|smiles?|stares?)\b[^.,;]{0,20}\b(?:at|for|into|to|toward) the (?:camera|lens|viewer)\b`)
)

// idles reports whether a beat only has someone stand, turn, look, smile or wait: no part of it of
// three words or more says anything else.
func idles(beat string) bool {
	beat = quotedLine.ReplaceAllString(beat, "something aloud")
	return idleVerb.MatchString(beat) && !slices.ContainsFunc(clauses.Split(beat, -1), func(part string) bool {
		return len(strings.Fields(part)) >= 3 && !idleVerb.MatchString(part)
	})
}

// quotedLine is a spoken line, which may say anything.
var quotedLine = regexp.MustCompile(`"[^"]*"|“[^”]*”`)

// fits reports whether an idea is of a known kind and delivers it: people who speak are quoted, a
// camera move goes with it, something happens, nobody only looks or poses at the viewer unless the
// kind is played to them, and nothing is slow.
func (i motionIdea) fits() bool {
	kind := strings.ToLower(strings.TrimSpace(i.Approach))
	slot := slotOf(kind)
	if slot < 0 || strings.TrimSpace(i.Camera) == "" || i.events() == 0 {
		return false
	}
	request := i.step().Request
	at := slices.IndexFunc(motionSlots[slot], func(k motionKind) bool { return k.id == kind })
	if kind != "vlog" && kind != "trend" && atViewer.MatchString(request) {
		return false
	}
	return (!motionSlots[slot][at].speaks || quotes(request)) && !slowIdea.MatchString(quotedLine.ReplaceAllString(request, "")) && !motion.Slow(request)
}

// keep is a reply's usable ideas, as many as each slot takes and no two of one kind or camera, and
// the kinds they use: scenes of several events that fit the clip and repeat neither one another nor
// what the account has lately seen or made.
func (m *motionAsk) keep(ideas []motionIdea) (kept []NextStep, used []string) {
	_, most := motion.Beats(m.seconds)
	had := slices.Clone(m.shown)
	for _, clip := range m.clips {
		had = append(had, NextStep{Request: clip})
	}
	filled := make([]int, len(motionSlots))
	var cameras []string
	for _, idea := range ideas {
		kind, step, camera := strings.ToLower(strings.TrimSpace(idea.Approach)), idea.step(), prompts.MenuKey(idea.Camera)
		if step.Label == "" || slices.Contains(used, kind) || !idea.fits() || filled[slotOf(kind)] == slotSize(slotOf(kind)) ||
			slices.Contains(cameras, camera) || idea.events() < 2 || len(idea.Beats) > most ||
			slices.ContainsFunc(had, func(other NextStep) bool {
				return prompts.MenuKey(other.Label) == prompts.MenuKey(step.Label) || Overlap(other.Request, step.Request, nil) >= sameIdea
			}) {
			continue
		}
		filled[slotOf(kind)]++
		step.kind = kind
		kept, used, had, cameras = append(kept, step), append(used, kind), append(had, step), append(cameras, camera)
	}
	// A second reply fills the first one's gaps, so the menu goes back in its slots' order.
	slices.SortStableFunc(kept, func(a, b NextStep) int { return slotOf(a.kind) - slotOf(b.kind) })
	return kept, used
}

// more asks for the ideas a reply left short, slot by slot, of the kinds it hasn't used.
func (m *motionAsk) more(used []string) string {
	var left []string
	for slot, kinds := range motionSlots {
		short := slotSize(slot)
		var open []string
		for _, k := range kinds {
			if slices.Contains(used, k.id) {
				short--
			} else if !k.speaks || !m.silent {
				open = append(open, k.id)
			}
		}
		if short > 0 {
			left = append(left, fmt.Sprintf("%d of %s", short, strings.Join(open, ", ")))
		}
	}
	return fmt.Sprintf("Only %d of your ideas can be used: the others hold a single event or too many, only have someone stand, turn, look, smile or wait, name no camera move, say slow, or repeat an idea, a kind or a camera. Write %d new ones with %s beats each: %s.",
		len(used), motionIdeasCount-len(used), m.count(), strings.Join(left, "; "))
}
