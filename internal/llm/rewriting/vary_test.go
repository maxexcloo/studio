package rewriting

import (
	"testing"
)

func TestVariationCount(t *testing.T) {
	t.Parallel()
	for n, want := range map[int]int{0: 4, 1: 4, 2: 2, 8: 8, 20: 8} {
		if got := VariationCount(n); got != want {
			t.Errorf("%d gave %d, want %d", n, got, want)
		}
	}
}
