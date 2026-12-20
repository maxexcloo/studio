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
	for range 20 {
		p := nextPlan(plans, 10, false, rng)
		energies[p.Energy]++
		plans = append([]motion.Plan{p}, plans...)
	}
	for _, e := range clipEnergies {
		if got := energies[e.value]; got != int(e.share/5) {
			t.Fatalf("energies should keep to their shares: %v", energies)
		}
	}
	if p := nextPlan(nil, 5, false, rng); p.Shots != 1 {
		t.Fatalf("a five-second clip should be one take: %+v", p)
	}
	single := []motion.Plan{{Energy: "calm", Shots: 1}, {Energy: "calm", Shots: 1}}
	if p := nextPlan(single, 10, false, rng); p.Shots != 2 {
		t.Fatalf("a new idea's clip should still take its share of cuts: %+v", p)
	}
	if p := nextPlan(single, 10, true, rng); p.Shots != 0 {
		t.Fatalf("a clip that opens on a picture should plan no cuts: %+v", p)
	}
}
