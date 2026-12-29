package projects

import (
	"math"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestTurnShares(t *testing.T) {
	t.Parallel()
	good, poor := 9.0, 2.0
	shares := turnShares([]wire.Project{
		{ID: 1, Enabled: true, Stats: wire.ProjectStats{Kept: 9, Discarded: 1, Review: &good}},
		{ID: 2, Enabled: true, Stats: wire.ProjectStats{Kept: 1, Discarded: 9, Review: &poor}},
		{ID: 3, Enabled: true, Favoured: true},
		{ID: 4, Enabled: false},
	})
	if shares[4] != 0 || shares[1] <= shares[2] || shares[2] < turnFloor/3 {
		t.Fatalf("shares should follow results, keep a floor and skip paused projects: %v", shares)
	}
	if total := shares[1] + shares[2] + shares[3]; math.Abs(total-1) > 1e-9 {
		t.Fatalf("shares should add up to every project turn: %v", total)
	}
}
