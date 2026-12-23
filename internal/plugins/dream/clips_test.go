package dream

import (
	"testing"

	"github.com/maxexcloo/studio/internal/motion"
)

// Each new clip's plan takes what Dream's latest clips have had least of, and cuts only where the
// clip is long enough.
func TestClipPlansVaryFromRecentClips(t *testing.T) {
	t.Parallel()
	rng := seeded()
	var plans []motion.Plan
	energies := map[string]int{}
	stories, cameras, spoken := map[string]bool{}, map[string]bool{}, 0
	for range 20 {
		p := nextPlan(plans, 10, false, true, rng)
		energies[p.Energy]++
		stories[p.Story], cameras[p.Camera] = true, true
		if p.Speech != "" {
			spoken++
		}
		if p.Lens == "" || p.Tone == "" {
			t.Fatalf("a plan should draw its lens and tone: %+v", p)
		}
		plans = append([]motion.Plan{p}, plans...)
	}
	for _, e := range clipEnergies {
		if got := energies[e.value]; got != int(e.share/5) {
			t.Fatalf("energies should keep to their shares: %v", energies)
		}
	}
	if len(stories) != 20 || len(cameras) != 20 || spoken != 10 {
		t.Fatalf("twenty clips should tell twenty stories with twenty camera moves, half of them spoken: %d, %d, %d", len(stories), len(cameras), spoken)
	}
	if p := nextPlan(nil, 5, false, true, rng); p.Shots != 1 {
		t.Fatalf("a five-second clip should be one take: %+v", p)
	}
	single := []motion.Plan{{Energy: "calm", Shots: 1}, {Energy: "calm", Shots: 1}}
	if p := nextPlan(single, 10, false, false, rng); p.Shots != 2 {
		t.Fatalf("a new idea's clip should still take its share of cuts: %+v", p)
	}
	if p := nextPlan(single, 10, true, false, rng); p.Shots != 0 || p.Speech != "" {
		t.Fatalf("a clip that opens on a picture should plan no cuts, and a silent model's no line: %+v", p)
	}
	if p := nextPlan(single, 30, true, true, rng); p.Shots != 6 {
		t.Fatalf("a long clip should be a scene of several shots: %+v", p)
	}
}
