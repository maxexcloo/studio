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
	events := map[string]int{}
	for range 12 {
		p := nextPlan(plans, 10, rng)
		events[p.Event]++
		plans = append([]motion.Plan{p}, plans...)
	}
	for _, e := range clipEvents {
		if events[e.value] != 2 {
			t.Fatalf("events should take even turns: %v", events)
		}
	}
	if p := nextPlan(nil, 5, rng); p.Shots != 1 {
		t.Fatalf("a five-second clip should be one take: %+v", p)
	}
}
