package prompts

import (
	"math/rand/v2"
	"testing"
)

func TestDrawPicksOneAlternativeFromEachGroup(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	seen := map[string]bool{}
	for range 200 {
		seen[Draw(rng, `Light it with {a candle|{warm|cold} neon}, keeping {"json": true}.`)] = true
	}
	want := []string{
		`Light it with a candle, keeping {"json": true}.`,
		`Light it with warm neon, keeping {"json": true}.`,
		`Light it with cold neon, keeping {"json": true}.`,
	}
	if len(seen) != len(want) {
		t.Fatalf("drew %d wordings, want %d: %v", len(seen), len(want), seen)
	}
	for _, w := range want {
		if !seen[w] {
			t.Errorf("never drew %q", w)
		}
	}
}
