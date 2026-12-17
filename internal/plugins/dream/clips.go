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
		{"calm: unhurried real-time movement that leaves one small but visible change", 25},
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
		{"a slow orbit around the subject at the event's peak, as if time almost stops", 1},
		{"a crane shot rising to reveal the place", 1},
		{"a whip pan to a reaction", 1},
		{"a first-person view moving through the scene", 1},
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
	parts := func(part func(motion.Plan) string) []string {
		out := make([]string, len(recent))
		for i, p := range recent {
			out[i] = part(p)
		}
		return out
	}
	shotsHad := make([]int, len(recent))
	for i, p := range recent {
		shotsHad[i] = p.Shots
	}
	return motion.Plan{
		Energy: balanced(clipEnergies, parts(func(p motion.Plan) string { return p.Energy }), nil, rng),
		Shots:  balanced(shots, shotsHad, nil, rng),
		Camera: balanced(clipCameras, parts(func(p motion.Plan) string { return p.Camera }), nil, rng),
		Event:  balanced(clipEvents, parts(func(p motion.Plan) string { return p.Event }), nil, rng),
		Tone:   balanced(clipTones, parts(func(p motion.Plan) string { return p.Tone }), nil, rng),
	}
}

// balanced is the option furthest below its target share among the recent values, ties drawn at
// random; weight, where given, scales an option's target share.
func balanced[T comparable](options []option[T], recent []T, weight func(T) float64, rng *rand.Rand) T {
	share := func(o option[T]) float64 {
		if weight == nil {
			return o.share
		}
		return o.share * weight(o.value)
	}
	var total float64
	for _, o := range options {
		total += share(o)
	}
	behind := func(o option[T]) float64 {
		n := 0
		for _, v := range recent {
			if v == o.value {
				n++
			}
		}
		return share(o)/total*float64(len(recent)+1) - float64(n)
	}
	var tied []T
	most := behind(options[0])
	for _, o := range options {
		switch b := behind(o); {
		case b > most+1e-9:
			most, tied = b, []T{o.value}
		case b > most-1e-9:
			tied = append(tied, o.value)
		}
	}
	return tied[rng.IntN(len(tied))]
}
