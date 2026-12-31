package rewriting

import (
	"slices"
	"testing"
)

// Prompts a rewrite pads with the same words are named, and those alike as given are left alone.
func TestDrawnTogetherNamesPromptsMadeAlike(t *testing.T) {
	t.Parallel()
	before := []string{
		"A baker lifts sourdough from a brick oven before dawn",
		"Two surfers run into grey winter waves with yellow boards",
		"An old violin maker sands a spruce plate beside a stove",
	}
	const padding = ", candid documentary photograph, soft window light, visible pores, natural asymmetry, shallow focus, muted palette, quiet mood"
	if got := drawnTogether(before, []string{before[0] + padding, before[1] + padding, before[2]}, ""); !slices.Equal(got, []string{"1", "2"}) {
		t.Errorf("padded alike: %q", got)
	}
	same := []string{before[0], before[0] + " in snow", before[2]}
	if got := drawnTogether(same, same, ""); len(got) != 0 {
		t.Errorf("alike as given: %q", got)
	}
	// What the person asks of who is shown is in each, and isn't padding.
	if got := drawnTogether(before, []string{before[0] + padding, before[1] + padding, before[2]}, "Candid"+padding); len(got) != 0 {
		t.Errorf("alike as asked: %q", got)
	}
}
