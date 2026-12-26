package dream

import (
	"math/rand/v2"
	"slices"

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
		{"atmospheric: a calm, expressive real-time moment with clear visual change in movement, light, or environment", 30},
		{"moderate: one purposeful, vivid action at real-time speed with real weight and follow-through", 45},
		{"high: energetic, full-body movement or dramatic momentum where the picture supports it", 25},
	}
	clipShots        = []option[int]{{1, 70}, {2, 30}}
	clipStories      = even(motion.Stories)
	clipImageStories = even(motion.ImageStories)
	clipCameras      = even(motion.Cameras)
	clipImageCameras = weighted(motion.ImageCameras,
		"a locked-off static camera that lets the performance fill the frame",
		"a steady lateral slide past foreground objects",
		"a pull back that reveals the surroundings",
	)
	clipLenses = even(motion.Lenses)
	clipTones  = even(motion.Tones)
	// About a fifth of clips on a model that speaks carry a speech option (used only when two or
	// more people are visibly in frame together, or a phone/radio is clearly in view).
	clipSpeeches = append(even(motion.Speeches), option[string]{"", float64(4 * len(motion.Speeches))})
)

// even are values as options of equal share.
func even(values []string) []option[string] {
	out := make([]option[string], len(values))
	for i, v := range values {
		out[i] = option[string]{v, 1}
	}
	return out
}

// weighted gives each value equal share, doubling each of heavier.
func weighted(values []string, heavier ...string) []option[string] {
	out := even(values)
	for i, o := range out {
		if slices.Contains(heavier, o.value) {
			out[i].share = 2
		}
	}
	return out
}

// A clip cuts only from twoShotSeconds long.
const twoShotSeconds = 8

// Dream balances a clip's plan against its latest planHistory clips and shows the writer its
// latest shownClips clip prompts.
const (
	planHistory = 20
	shownClips  = 12
)

// nextPlan is a clip's plan: in each part, the choice furthest below its target share among the
// recent plans, ties drawn at random, cutting only where the clip's seconds allow, with a spoken
// line only for a model that speaks. A clip that opens on a picture stays one take, keeps frame 1's
// lens (Lens left ""), and draws only from I2V-safe stories and camera moves; a long clip is a
// scene of as many shots as it holds.
func nextPlan(recent []motion.Plan, seconds float64, opens, speaks bool, rng *rand.Rand) motion.Plan {
	recent = recent[:min(len(recent), planHistory)]
	shots := clipShots[:1]
	if seconds >= twoShotSeconds {
		shots = clipShots
	}
	parts := func(part func(motion.Plan) string) []string {
		out := make([]string, len(recent))
		for i, p := range recent {
			out[i] = part(p)
		}
		return out
	}
	stories, cameras := clipStories, clipCameras
	if opens {
		cameras = clipImageCameras
		if seconds < motion.LongSeconds {
			stories = clipImageStories
		}
	}
	plan := motion.Plan{
		Energy: balanced(clipEnergies, parts(func(p motion.Plan) string { return p.Energy }), nil, rng),
		Story:  balanced(stories, parts(func(p motion.Plan) string { return p.Story }), nil, rng),
		Camera: balanced(cameras, parts(func(p motion.Plan) string { return p.Camera }), nil, rng),
		Tone:   balanced(clipTones, parts(func(p motion.Plan) string { return p.Tone }), nil, rng),
	}
	if !opens {
		lenses := slices.DeleteFunc(slices.Clone(clipLenses), func(o option[string]) bool {
			return !motion.LensFits(plan.Camera, o.value)
		})
		if len(lenses) == 0 {
			lenses = clipLenses
		}
		plan.Lens = balanced(lenses, parts(func(p motion.Plan) string { return p.Lens }), nil, rng)
	}
	if speaks {
		plan.Speech = balanced(clipSpeeches, parts(func(p motion.Plan) string { return p.Speech }), nil, rng)
	}
	if seconds >= motion.LongSeconds {
		plan.Shots = motion.Shots(seconds)
		return plan
	}
	if opens {
		return plan
	}
	var shotsHad []int
	for _, p := range recent {
		if p.Shots > 0 {
			shotsHad = append(shotsHad, p.Shots)
		}
	}
	plan.Shots = balanced(shots, shotsHad, nil, rng)
	return plan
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
