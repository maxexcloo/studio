package prompts

import (
	"math/rand/v2"
	"strings"
	"testing"
)

// A reply's drawn lines never share a value on an axis long enough to give each its own, and no
// axis lists a value twice.
func TestCuesGiveEachPromptItsOwnChoices(t *testing.T) {
	axes := []Axis{Settings, Actions, Lighting, Compositions, Moods, Media, Palettes, Subjects}
	for _, axis := range axes {
		seen := map[string]bool{}
		for _, v := range axis.Values {
			if seen[v] {
				t.Errorf("%s lists %q twice", axis.Name, v)
			}
			seen[v] = true
		}
	}
	lines := Cues(rand.New(rand.NewPCG(1, 2)), 12, Settings, Actions, Lighting, Compositions)
	seen := map[string]bool{}
	for _, line := range lines {
		_, choices, _ := strings.Cut(line, ". ")
		for choice := range strings.SplitSeq(choices, "; ") {
			if seen[choice] {
				t.Errorf("%q drawn for two prompts of one reply", choice)
			}
			seen[choice] = true
		}
	}
}
