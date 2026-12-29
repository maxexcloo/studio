package motion

import (
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
)

// Plan is a clip's variety slot: each part is what the writer is told, "" for one the request
// already decides. Story, Camera, Lens and Tone come from the craft catalogues; Speech is how its
// spoken line is used, "" for a clip that carries itself on sound alone.
type Plan struct {
	Energy string `json:"energy"`
	Shots  int    `json:"shots"`
	Story  string `json:"story,omitempty"`
	Camera string `json:"camera,omitempty"`
	Lens   string `json:"lens,omitempty"`
	Tone   string `json:"tone,omitempty"`
	Speech string `json:"speech,omitempty"`
}

// PlanHistory is how many of the latest clips' plans a new one is balanced against.
const PlanHistory = 20

// What a plan draws from, beside the craft catalogues.
var (
	energies = []prompts.Option[string]{
		{Value: "calm: small, natural movements by people and things, with room for a look or a breath", Share: 15},
		{Value: "gentle: soft, easy movement with one clear change", Share: 15},
		{Value: "measured: deliberate, unhurried action at real-time speed, each move carried through", Share: 20},
		{Value: "lively: quick, light, constant real-time movement by people and things, with one clear physical change", Share: 15},
		{Value: "moderate: purposeful, vivid physical action at real-time speed with real weight and follow-through", Share: 20},
		{Value: "high: energetic, full-body movement and headlong momentum, with everything loose in the scene set moving", Share: 15},
	}
	textShots = []prompts.Option[int]{{Value: 1, Share: 70}, {Value: 2, Share: 30}}
	stories   = prompts.Even(Stories)
	opened    = prompts.Even(ImageStories)
	// Half of clips on a model that speaks carry a line, used only where someone can say it.
	speeches = append(prompts.Even(Speeches), prompts.Option[string]{Share: float64(len(Speeches))})
)

// What a plan's parts are like, so a quiet clip draws no chase and a headlong one no lull.
var (
	quietPart = regexp.MustCompile(`^(?:calm|gentle|measured|serene|tender|approach|tending):|^a gentle `)
	boldPart  = regexp.MustCompile(`^(?:lively|high|interruption|gamble|aftermath|reaction|pursuit|chain reaction|contest|rescue|race against time|escalation|kinetic|chaotic|suspenseful|triumphant):|^a (?:brisk push|whip pan|crash zoom|follow at a run|fast circle|camera that travels with a thrown)`)
)

// Parts are the parts of a clip its request already decides, which its plan leaves alone.
// Silent is speech decided by ruling it out, and Mood an energy and tone taken from the opening
// picture itself.
type Parts struct{ Events, Camera, Speech, Silent, Mood bool }

// With is the parts either decides.
func (p Parts) With(other Parts) Parts {
	return Parts{p.Events || other.Events, p.Camera || other.Camera, p.Speech || other.Speech, p.Silent || other.Silent, p.Mood || other.Mood}
}

// Settle adds what a template or modifier decides to the brief. Applied in turn, a later one's word
// on speech replaces an earlier one's.
func (b *Brief) Settle(parts Parts, talk bool) {
	if parts.Speech {
		b.Talk, b.Decided.Silent = talk, false
	}
	b.Decided = b.Decided.With(parts)
}

const moveWords = `(?:push(?:es|ing)?|pull(?:s|ing)?)[- ](?:in|out|back)|(?:whip[- ])?pan(?:s|ning)?|tilt(?:s|ing)? (?:up|down)|track(?:s|ing)(?: shot)?|truck(?:s|ing) (?:left|right)|orbit(?:s|ing)?|crane(?:s|d)?(?: shot| up| down)|handheld|hand-held|steadicam|(?:crash )?zoom(?:s|ing)?|doll(?:y|ies|ying)|drone|rack focus|point[- ]of[- ]view|pov|locked[- ]off|static (?:camera|shot|frame)`

var (
	cameraAsk = regexp.MustCompile(`(?i)\b(?:camera|` + moveWords + `)\b`)
	// cameraOnly is a sentence that only directs the camera.
	cameraOnly = regexp.MustCompile(`(?i)^\W*(?:(?:a|an|the|with|use|make|do|one|slow|slowly|fast|quick|quickly|steady|gentle|smooth|smoothly|brisk|close|low|high|wide)\s+)*(?:camera|` + moveWords + `)\b`)
	// cutOnly is one that only says how it is cut.
	cutOnly   = regexp.MustCompile(`(?i)^\W*(?:(?:in|as|with|use|make|it|a|the|an|quick|hard|jump|fast|several|two|three|short) )*(?:cuts?(?: (?:to|once|twice|between|back)\b|\W*$)|shots?\b|no cuts|one (?:continuous )?(?:shot|take)|single[- ]take|unbroken (?:shot|take))`)
	speechAsk = regexp.MustCompile(`(?i)\b(?:say(?:s|ing)?|speak(?:s|ing)?|talk(?:s|ing)?|tell(?:s|ing)?|ask(?:s|ing)?|whisper(?:s|ing)?|shout(?:s|ing)?|yell(?:s|ing)?|argu(?:e|es|ing)|chat(?:s|ting)?|repl(?:y|ies)|sing(?:s|ing)?|dialogue|conversation|speech|spoken|silent(?:ly)?|silence|wordless(?:ly)?)\b|["“]`)
	silentAsk = regexp.MustCompile(`(?i)\b(?:(?:no|without)(?: \w+)? (?:talk(?:ing)?|speaking|speech|dialogue|conversation|words)|says? nothing|silent(?:ly)?|in silence|wordless(?:ly)?)\b|\b(?:nobody|no one|never) (?:speaks?|talks?|says anything)\s*(?:$|[.,:;!\n])`)
	refusal   = regexp.MustCompile(`(?i)^\W*(?:(?:and|with) )?(?:no|without|nobody|never)\b`)
	sentences = regexp.MustCompile(`[.!?\n;]+`)
)

// Named are the parts words name themselves: a camera move, speech or its absence, and events in
// any sentence that does more than direct the camera.
func Named(words string) Parts {
	parts := Parts{Camera: cameraAsk.MatchString(words), Speech: speechAsk.MatchString(words), Silent: silentAsk.MatchString(words)}
	parts.Speech = parts.Speech || parts.Silent
	for _, sentence := range sentences.Split(words, -1) {
		// A camera direction runs to the end of its sentence, a cut or a refusal to the next comma.
		for clause := range strings.SplitSeq(sentence, ",") {
			if cameraOnly.MatchString(clause) {
				break
			}
			if strings.TrimSpace(clause) != "" && !cutOnly.MatchString(clause) && !refusal.MatchString(clause) {
				parts.Events = true
			}
		}
	}
	return parts
}

// What a guide says its model breaks on.
var (
	breaksTwisting = regexp.MustCompile(`(?i)\b(?:twist\w*|tumbl\w*|juggl\w*)[^.\n]*\b(?:break|breaks|fail|fails|fall apart)\b`)
	breaksSpeech   = regexp.MustCompile(`(?i)\b(?:speech|dialogue|lip[- ]sync)\b[^.\n]*\b(?:break|breaks|fail|fails|fall apart|unsupported)\b`)
	// Twisting plans ask for the fast, turning bodies and things such a model breaks on.
	twisting = regexp.MustCompile(`^(?:contest:|a fast circle|a camera that travels with a thrown)`)
)

// Direct draws the clip's plan: in each part the request leaves open, the choice furthest below its
// share among the recent plans, newest first. It keeps to what the model makes, by its family,
// length, sound and guide, and to what their taste allows. A clip that opens on a picture keeps
// that picture's lens, and one a loaded LoRA or its chat leads draws no story against it.
func (b *Brief) Direct(recent []Plan, rng *rand.Rand) {
	recent = recent[:min(len(recent), PlanHistory)]
	seconds := b.clipSeconds()
	guide := strings.Join(b.Guides, "\n")
	tame := breaksTwisting.MatchString(guide)
	draw := func(options []prompts.Option[string], part func(Plan) string, fits func(string) bool) string {
		kept := slices.DeleteFunc(slices.Clone(options), func(o prompts.Option[string]) bool {
			return o.Value != "" && (tame && twisting.MatchString(o.Value) || b.avoids(o.Value) || fits != nil && !fits(o.Value))
		})
		if len(kept) == 0 {
			return ""
		}
		had := make([]string, len(recent))
		for i, p := range recent {
			had[i] = part(p)
		}
		return prompts.Balanced(kept, had, nil, rng)
	}
	var plan Plan
	// A clip asked or needed to be fast, or asked to be calm, is drawn as one.
	fast := b.forceful()
	calm := !fast && !b.Decided.Mood && (b.wantsCalm() || b.wantsSlow())
	if !b.Decided.Mood {
		plan.Energy = draw(energies, func(p Plan) string { return p.Energy }, func(energy string) bool {
			return !(fast && quietPart.MatchString(energy) || calm && boldPart.MatchString(energy))
		})
		fast, calm = fast || strings.HasPrefix(plan.Energy, "high:"), calm || quietPart.MatchString(plan.Energy)
	}
	suits := func(part string) bool {
		return !(fast && quietPart.MatchString(part) || calm && boldPart.MatchString(part))
	}
	if !b.Decided.Mood {
		plan.Tone = draw(prompts.Even(Tones), func(p Plan) string { return p.Tone }, suits)
	}
	if !b.Decided.Events && len(b.LeadLoRAs) == 0 && !b.chatLed() {
		shapes := opened
		if b.Opening == nil || seconds >= LongSeconds {
			shapes = stories
		}
		plan.Story = draw(shapes, func(p Plan) string { return p.Story }, suits)
	}
	if !b.Decided.Camera {
		plan.Camera = draw(prompts.Even(Cameras), func(p Plan) string { return p.Camera }, suits)
	}
	if b.Opening == nil {
		plan.Lens = draw(prompts.Even(Lenses), func(p Plan) string { return p.Lens }, func(lens string) bool { return LensFits(plan.Camera, lens) })
	}
	if b.Audio && !b.Decided.Speech && !breaksSpeech.MatchString(guide) {
		plan.Speech = draw(speeches, func(p Plan) string { return p.Speech }, nil)
	}
	switch {
	case b.Opening == nil && seconds >= LongSeconds || b.Opening != nil && b.Closing == nil && b.Family == H3Family && seconds >= LongSeconds:
		plan.Shots = Shots(seconds)
	case b.Opening == nil && seconds >= cutSeconds:
		var had []int
		for _, p := range recent {
			if p.Shots > 0 {
				had = append(had, p.Shots)
			}
		}
		plan.Shots = prompts.Balanced(textShots, had, nil, rng)
	case b.Opening == nil:
		plan.Shots = 1
	case b.Closing == nil && Cuts(b.Family, seconds):
		plan.Shots = 2
	}
	b.Plan = &plan
}

// cutSeconds is the length from which a clip may cut.
const cutSeconds = 8

// Cuts reports whether a clip that opens on a picture may cut once to a new angle by itself: only
// H3 holds its people and place across a cut.
func Cuts(family string, seconds float64) bool { return family == H3Family && seconds >= cutSeconds }
