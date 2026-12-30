package learn

import "testing"

// Two scenes of one character share its description and look alike, so only a picture made from
// another carries it on.
func TestOnlyAPictureMadeFromAnotherFollowsIt(t *testing.T) {
	t.Parallel()
	const who = "a tall lighthouse keeper with a grey beard, a yellow coat and a brass lantern "
	project := int64(7)
	start := Base{ID: 1, Prompt: who + "climbs the spiral stair", shape: 1, vector: []float32{1, 0}}
	for name, c := range map[string]struct {
		next Base
		want bool
	}{
		"another scene of the character": {Base{Prompt: who + "mends a net on the quay"}, false},
		"a sibling edit":                 {Base{Prompt: who + "mends a net on the quay", parent: 9, References: []int64{9}}, false},
		"an edit":                        {Base{Prompt: "dawn", parent: 1}, true},
		"made with it as a reference":    {Base{Prompt: "dawn", References: []int64{9, 1}}, true},
		"the same prompt again":          {Base{Prompt: start.Prompt, parent: 1}, false},
		"another project's":              {Base{Prompt: "dawn", parent: 1, ProjectID: &project}, false},
	} {
		c.next.ID, c.next.shape, c.next.vector = 2, start.shape, start.vector
		if got := c.next.Follows(start); got != c.want {
			t.Errorf("%s: follows %t, want %t", name, got, c.want)
		}
	}
}
