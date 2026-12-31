package wording

import "testing"

func TestTakesUp(t *testing.T) {
	t.Parallel()
	const work, dog = "People at work", "A dog in an outdoor setting, natural daylight"
	for name, test := range map[string]struct {
		request, idea, prompt string
		want                  bool
	}{
		"its own words":      {work, "a welder of 60 mends a trawler's hull in a dry dock", "A welder in his sixties mends the rusted hull of a trawler.", true},
		"other forms":        {work, "a potter shapes a tall vase in a shed", "Clay turning under wet hands as pottery takes shape.", true},
		"synonyms but one":   {work, "a welder of 60 mends a trawler's hull in a dry dock", "A gray-haired man repairs a fishing boat's hull at a shipyard.", true},
		"too few to tell":    {work, "a baker of 25", "A young man pulls bread from an oven.", true},
		"no idea":            {work, "", "A clerk at a desk.", true},
		"another picture":    {work, "a welder of 60 mends a trawler's hull in a dry dock", "One person absorbed in their work at a worn wooden workbench.", false},
		"only the request's": {dog, "a border terrier digs up wet sand on a windy beach", "A medium-sized mixed-breed dog stands on grass in natural daylight, an outdoor setting.", false},
		"only passing words": {work, "an older woman wearing a harness prunes a tall cedar", "An older woman wearing glasses writes at a desk.", false},
	} {
		if got := TakesUp(test.prompt, test.idea, test.request); got != test.want {
			t.Errorf("%s: %v, want %v", name, got, test.want)
		}
	}
}

// The scale's names say how many of its words a prompt shares with one as long.
func TestTheScaleOfOverlap(t *testing.T) {
	t.Parallel()
	words := func(prefix string, n int) (out string) {
		for i := range n {
			out += " " + prefix + string(rune('a'+i))
		}
		return out
	}
	for name, c := range map[string]struct {
		limit      float64
		shared, of int
	}{"akin": {Akin, 13, 24}, "repeating": {Repeating, 15, 24}, "same": {Same, 18, 24}, "copied": {Copied, 21, 24}} {
		at := func(shared int) float64 {
			return Overlap(words("shared", shared)+words("one", c.of-shared), words("shared", shared)+words("two", c.of-shared), "")
		}
		if at(c.shared) < c.limit || at(c.shared-1) >= c.limit {
			t.Errorf("%s starts at %.2f, but %d of %d words are %.3f and one fewer %.3f", name, c.limit, c.shared, c.of, at(c.shared), at(c.shared-1))
		}
	}
}
