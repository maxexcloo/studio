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
		p := nextPlan(plans, 10, rng)
		energies[p.Energy]++
		plans = append([]motion.Plan{p}, plans...)
	}
	for _, e := range clipEnergies {
		if got := energies[e.value]; got != int(e.share/5) {
			t.Fatalf("energies should keep to their shares: %v", energies)
		}
	}
	if p := nextPlan(nil, 5, rng); p.Shots != 1 {
		t.Fatalf("a five-second clip should be one take: %+v", p)
	}
}
