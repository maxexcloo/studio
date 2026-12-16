package dream

import (
	"math/rand/v2"

	"github.com/maxexcloo/studio/internal/motion"
)

// option is one value of a clip plan's part, with its target share of clips.
type option[T comparable] struct {
	value T
	share float64
}

// A clip's plan draws each part from these, as the motion writer is told them.
var (
	clipEnergies = []option[string]{
		{"calm: unhurried real-time movement around one small but visible event", 25},
		{"moderate: purposeful real-time movement, a clear event and a reaction", 40},
		{"high action: fast, physical, full-body movement with visible momentum, such as running, jumping, dancing, throwing, catching, a collision or a chase", 35},
	}
	clipShots   = []option[int]{{1, 50}, {2, 35}, {3, 15}}
	clipCameras = []option[string]{
		{"handheld, close to the action, with a slight shake", 1},
		{"an arc around the subject as they move", 1},
		{"a pull-back that reveals more of the place as the event lands", 1},
		{"a push-in at medium speed, timed to the event", 1},
		{"a locked-off frame that the action crosses or fills", 1},
		{"a tracking shot that moves alongside the subject", 1},
	}
	clipEvents = []option[string]{
		{"an exchange with someone in frame, or someone stepping in from out of frame", 1},
		{"a surprise or mishap in the scene and how they deal with it", 1},
		{"a full-body move: they get up, walk, run, turn or change position", 1},
		{"something in the place changes and they respond", 1},
		{"they use a prop that is in the frame, and it does something", 1},
		{"a reveal: they show, open or uncover something in the scene", 1},
	}
	clipTones = []option[string]{{"confident", 1}, {"playful", 1}, {"tender", 1}, {"tense", 1}, {"wistful", 1}}
)

// A clip cuts once only from twoShotSeconds long, twice from threeShotSeconds.
const (
	twoShotSeconds   = 6
	threeShotSeconds = 8
)

// Dream balances a clip's plan against its latest planHistory clips and shows the writer its
// latest shownClips clip prompts.
const (
	planHistory = 20
	shownClips  = 5
)

// nextPlan is a clip's plan: in each part, the choice furthest below its target share among the
// recent plans, ties drawn at random, cutting only where the clip's seconds allow.
func nextPlan(recent []motion.Plan, seconds float64, rng *rand.Rand) motion.Plan {
	recent = recent[:min(len(recent), planHistory)]
	shots := clipShots[:1]
	if seconds >= twoShotSeconds {
		shots = clipShots[:2]
	}
	if seconds >= threeShotSeconds {
		shots = clipShots
	}
	return motion.Plan{
		Energy: balanced(clipEnergies, recent, func(p motion.Plan) string { return p.Energy }, rng),
		Shots:  balanced(shots, recent, func(p motion.Plan) int { return p.Shots }, rng),
		Camera: balanced(clipCameras, recent, func(p motion.Plan) string { return p.Camera }, rng),
		Event:  balanced(clipEvents, recent, func(p motion.Plan) string { return p.Event }, rng),
		Tone:   balanced(clipTones, recent, func(p motion.Plan) string { return p.Tone }, rng),
	}
}

func balanced[T comparable](choices []option[T], recent []motion.Plan, part func(motion.Plan) T, rng *rand.Rand) T {
	var total float64
	for _, c := range choices {
		total += c.share
	}
	behind := func(c option[T]) float64 {
		n := 0
		for _, p := range recent {
			if part(p) == c.value {
				n++
			}
		}
		return c.share/total*float64(len(recent)+1) - float64(n)
	}
	var tied []T
	most := behind(choices[0])
	for _, c := range choices {
		switch b := behind(c); {
		case b > most+1e-9:
			most, tied = b, []T{c.value}
		case b > most-1e-9:
			tied = append(tied, c.value)
		}
	}
	return tied[rng.IntN(len(tied))]
}
