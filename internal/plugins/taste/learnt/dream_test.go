package learnt

import (
	"testing"
)

// An import often says what it shows only in its caption.
func TestDreamBuildsOnLikesWithOnlyACaption(t *testing.T) {
	t.Parallel()
	best := bestLiked([]sample{
		{id: 1, prompt: " ", caption: "A heron stands in reeds. ", weight: 1},
		{id: 2, prompt: "a lighthouse", caption: "A tower by the sea.", weight: 1},
		{id: 3, weight: 1},
	})
	if len(best) != 2 || best[0].prompt != "A heron stands in reeds." || best[1].prompt != "a lighthouse" {
		t.Fatalf("got %+v", best)
	}
}
