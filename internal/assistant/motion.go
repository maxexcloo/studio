package assistant

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/tools"
)

// motionIdeasCount is how many motion ideas a menu shows, chosen from motionIdeasAsked.
const (
	motionIdeasCount = 6
	motionIdeasAsked = 3 * motionIdeasCount
)

// motionAsk is what one menu's motion ideas are asked for with, and checked against.
type motionAsk struct {
	// silent is a model that makes no sound.
	silent bool
	// seconds is the clip's length, and cuts says its model and length hold more than one shot.
	seconds float64
	cuts    bool
	// shown are ideas the account's menus lately held, and clips what its latest videos show, which
	// keep checks the ideas against.
	shown []NextStep
	clips []string
}

// motionAsk paces a menu's ideas to the clip the account's Animate menu makes, and keeps them apart
// from the menu's last ones.
func (s *Service) motionAsk(ctx context.Context, a accounts.Account, key savedKey) *motionAsk {
	s.recall(ctx, key)
	ask := &motionAsk{seconds: animatedSeconds, shown: s.saved.ideas(key), clips: s.recentMotions(ctx, a.ID)}
	if s.Queue == nil || s.Radiance == nil {
		return ask
	}
	video, err := tools.ResolveModel(ctx, s.Services, a, tools.RoleVideo, "")
	if err != nil {
		return ask
	}
	model := video.Model
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return ask
	}
	if video, err := s.Generation(ctx, models, model); err == nil {
		ask.silent = !video.Audio
		if usual, err := s.clipSeconds(ctx, a, video, model); err == nil && usual > 0 {
			ask.seconds = usual
		}
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, model))
	if err != nil {
		slog.Warn("Studio could not read a model's prompt format", "model", model, "error", err)
	}
	ask.cuts = motion.Cuts(prompting, ask.seconds)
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
	sound, speech := " with natural sound", "People in frame together may speak to each other, in quotation marks, about something in this picture and never small talk; someone alone speaks only to the viewer, and only where this picture suits that."
	if m.silent {
		sound, speech = "", "The clip has no sound, so nobody speaks."
	}
	return strings.Join([]string{
		fmt.Sprintf(`Under "motion", name %d ideas for a %s second video clip%s that opens on this image as its first frame; Studio shows the person the %d that differ most. First read the picture's own register, from quiet and tender to wild, and play every idea at it. Each is a small scene in which something happens:`,
			motionIdeasAsked, strconv.FormatFloat(m.seconds, 'f', -1, 64), sound, motionIdeasCount),
		`- "beats": ` + m.count() + ` in time order, each one present-tense sentence of 8 to 16 words showing one clear event. The first starts something, each next one happens because of it, and the last leaves things visibly different from the opening. An event takes 2 to 3 seconds to see, so never pack two into a beat.`,
		"- Use the place and its props, let people and animals deal with one another, and let the world act back, as gently or as forcefully as the picture suggests. A glance, a smile or a shift of weight can be a beat where it answers what came before; a camera move alone never is, and at least one beat of every idea is something done rather than only seen or felt.",
		"- Keep everyone's identity, build and outfit, and the place, style and light. Whatever comes in must belong there. Never add a child. " + speech,
		`- "camera": one sentence starting "The camera" that says how it follows this action. ` + take,
		"- Everything moves in real time from the first frame, as gentle or as brisk as the scene really is.",
		"- Make the ideas differ in what sets them off, who or what acts, how it turns out and how the camera tells it, not only in detail.",
	}, "\n")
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

// motionIdea is a next-steps motion idea as the writer returns it: what happens beat by beat, and the
// camera that follows it.
type motionIdea struct {
	Label  string   `json:"label"`
	Brief  string   `json:"brief"`
	Beats  []string `json:"beats"`
	Camera string   `json:"camera"`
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

// events is how many different things happen in an idea, leaving out beats that move the camera or say
// another again. A look or a pause counts beside something done, and an idea of nothing else has none.
func (i motionIdea) events() int {
	var kept []string
	done := false
	for _, beat := range i.Beats {
		if strings.TrimSpace(beat) != "" && !cameraBeat.MatchString(beat) &&
			!slices.ContainsFunc(kept, func(other string) bool { return Overlap(other, beat, nil) >= sameIdea }) {
			kept, done = append(kept, beat), done || !idles(beat)
		}
	}
	if !done {
		return 0
	}
	return len(kept)
}

var (
	// idleVerb is what someone does while nothing happens. A turn is one only of themselves: turning a
	// crank is an event.
	idleVerb = regexp.MustCompile(`(?i)\b(?:(?:sit|wait|pause|hesitate|pose|smile|grin|nod|blink|breathe|gaze|stare|glance|look|watch|think|realize|notice|wonder)s?\b|watches\b|stands?(?: (?:still|there|motionless|quietly|alone|tall|at|in|on|by|beside|near|under|before|facing)\b|\W*$)|leans? (?:in|back|against)\b|turns?(?: (?:around|round|away|back|to|toward|towards|(?:her|his|their|its) (?:head|face|body|gaze|eyes|shoulders))\b|\W*$)|expression (?:changes|shifts|softens)\b)`)
	// clauses divides a beat into the things it says happen.
	clauses = regexp.MustCompile(`(?i)[,;.:]|\b(?:and|as|before|then|until|when|while)\b`)
	// atViewer is a look or pose for the viewer, which only someone speaking to them may hold.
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

// fits reports whether an idea works as a clip: a camera move goes with it, something happens, nobody
// only looks or poses at the viewer, and nobody speaks in a silent one.
func (i motionIdea) fits(silent bool) bool {
	request := i.step().Request
	speaks := quotes(request)
	return strings.TrimSpace(i.Camera) != "" && i.events() > 0 && !(speaks && silent) && (speaks || !atViewer.MatchString(request))
}

// keep is the usable ideas: scenes of several events that fit the clip and repeat neither one another
// nor what the account has lately seen or made.
func (m *motionAsk) keep(ideas []motionIdea) (kept []NextStep) {
	_, most := motion.Beats(m.seconds)
	had := slices.Clone(m.shown)
	for _, clip := range m.clips {
		had = append(had, NextStep{Request: clip})
	}
	for _, idea := range ideas {
		step := idea.step()
		if step.Label == "" || !idea.fits(m.silent) || idea.events() < 2 || len(idea.Beats) > most ||
			slices.ContainsFunc(had, func(other NextStep) bool {
				return prompts.MenuKey(other.Label) == prompts.MenuKey(step.Label) || Overlap(other.Request, step.Request, nil) >= sameIdea
			}) {
			continue
		}
		kept, had = append(kept, step), append(had, step)
	}
	return kept
}

// more asks for the ideas a reply left short of a menu, of which usable can be used.
func (m *motionAsk) more(usable int) string {
	return fmt.Sprintf("Only %d of your ideas can be used: the others hold a single event or too many, only have someone stand, turn, look, smile or wait, name no camera move, or repeat an idea. Write %d new ones with %s beats each.",
		usable, motionIdeasCount-usable, m.count())
}
