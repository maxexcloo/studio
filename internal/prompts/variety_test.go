package prompts

import (
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
)

// A reply's drawn lines never share a value on an axis long enough to give each its own, and no
// axis lists a value twice.
func TestCuesGiveEachPromptItsOwnChoices(t *testing.T) {
	axes := []Axis{Lighting, Compositions, Moods, Media, Palettes, Subjects, Expressions, Gazes}
	for _, axis := range axes {
		seen := map[string]bool{}
		for _, v := range axis.Values {
			if seen[v] {
				t.Errorf("%s lists %q twice", axis.Name, v)
			}
			seen[v] = true
		}
	}
	lines := Cues(rand.New(rand.NewPCG(1, 2)), 12, Lighting, Compositions)
	seen := map[string]bool{}
	for _, line := range lines {
		for choice := range strings.SplitSeq(line, "; ") {
			if seen[choice] {
				t.Errorf("%q drawn for two prompts of one reply", choice)
			}
			seen[choice] = true
		}
	}
}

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

func TestLeastAlike(t *testing.T) {
	t.Parallel()
	const dress = "Eight pictures of a woman in a red dress"
	for name, test := range map[string]struct {
		request       string
		ideas, recent []string
		n             int
		want          []int
	}{
		"made lately": {dress, []string{"a woman in a red dress tackles a football on a castle rampart", "a woman in a red dress rows a skiff", "a woman in a red dress tunes a cello"},
			[]string{"Castle Football Tackle", "Woman in Red Dress"}, 2, []int{1, 2}},
		"like another":   {"Dogs", []string{"a beagle digs on a beach", "a beagle runs on a beach", "a husky pulls a sled"}, nil, 2, []int{0, 2}},
		"named in it":    {"A cat, a dog and a horse", []string{"a cat naps", "a cat leaps", "a dog swims", "a horse grazes"}, nil, 3, []int{0, 2, 3}},
		"ties, in order": {"Dogs", []string{"a beagle digs", "a husky pulls", "a corgi naps"}, []string{"Beagle Digs"}, 2, []int{1, 2}},
		"too few":        {"Dogs", []string{"a beagle digs"}, []string{"Beagle Digs"}, 3, []int{0}},
		"none":           {"Dogs", nil, nil, 3, nil},
	} {
		if got := LeastAlike(test.ideas, test.recent, test.request, test.n); !slices.Equal(got, test.want) {
			t.Errorf("%s: %v, want %v", name, got, test.want)
		}
	}
}
