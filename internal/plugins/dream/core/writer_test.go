package core

import (
	"testing"

	"github.com/maxexcloo/studio/internal/wording"
)

func TestParseAspectAndOverlap(t *testing.T) {
	t.Parallel()
	if r, ok := ParseAspect("2:3"); !ok || r < 0.66 || r > 0.67 {
		t.Fatalf("parseAspect(2:3) = %v, %v", r, ok)
	}
	if r, ok := ParseAspect("landscape"); !ok || r != 1.5 {
		t.Fatalf("parseAspect(landscape) = %v, %v", r, ok)
	}
	if _, ok := ParseAspect("bogus"); ok {
		t.Fatal("parseAspect(bogus) should fail")
	}
	a := wording.Normalised("A sunlit stone courtyard with ivy climbing old arches and warm afternoon shadows")
	b := wording.Normalised("A sunlit stone courtyard with ivy climbing weathered arches and warm afternoon shadows")
	if got := wording.Overlap(a, b, ""); got < 0.55 {
		t.Fatalf("near-duplicate overlap = %v, want >= 0.55", got)
	}
}
