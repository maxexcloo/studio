package prompts

import (
	"slices"
	"testing"
)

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

func TestUnlikeThinsNearCopies(t *testing.T) {
	t.Parallel()
	texts := []string{"a lighthouse in fog", "a lighthouse in thick fog", "a baker dusting loaves", "a lighthouse at dusk"}
	for n, want := range map[int][]string{0: nil, 2: {texts[0], texts[2]}, 9: {texts[0], texts[2], texts[3], texts[1]}} {
		if got := Unlike(texts, n); !slices.Equal(got, want) {
			t.Errorf("%d: %q, want %q", n, got, want)
		}
	}
}
