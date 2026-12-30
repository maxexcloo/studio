package learn

import (
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

// Every comparison labels its sides and says why it was made, naming LoRAs as the Library does.
func TestComparisonsSayWhatTheyVary(t *testing.T) {
	t.Parallel()
	k := loras.LoRAs{"soft_glow": {Description: "Soft light"}}
	source := Base{Prompt: "a pier", Model: "a", Params: map[string]any{"guidance_scale": 3.0}}
	want := map[string]string{"model": "Comparing models on a clip you liked", "lora": "Seeing what Soft Glow adds to a clip you liked",
		"strength": "Finding the best strength of Soft Glow on a clip you liked", "cfg": "Comparing guidance on a clip you liked", "wording": "Comparing two wordings of a clip you liked"}
	for _, x := range ComparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"soft_glow"}}, nil, Learnt{LoRAs: k, Reword: true}, dreamtest.Seeded()) {
		if got := x.Why("a clip you liked", k); got != want[x.Name] || x.Question == "" {
			t.Errorf("%s: %q, want %q", x.Name, got, want[x.Name])
		}
		delete(want, x.Name)
		for _, s := range x.sides {
			if x.Name != "model" && s.Label == "" || strings.Contains(s.Label, "soft_glow") {
				t.Errorf("%s: a side is labelled %q", x.Name, s.Label)
			}
		}
	}
	if len(want) != 0 {
		t.Errorf("no comparison of %v", want)
	}
}

// A model the account likes poorly is still compared, less often than another.
func TestPoorModelsAreStillCompared(t *testing.T) {
	t.Parallel()
	picks := dreamtest.Draws(1000, func(rng *rand.Rand) string {
		for _, x := range ComparisonAxes(Base{Model: "a", Params: map[string]any{}}, []string{"a", "poor", "fine"}, nil, nil,
			Learnt{Poor: func(model string) bool { return model == "poor" }}, rng) {
			if x.Name == "model" {
				return x.sides[1].Model
			}
		}
		return ""
	})
	if picks["poor"] < 150 || picks["poor"] > picks["fine"]/2 {
		t.Errorf("a poor model should be compared for a bounded share: %v", picks)
	}
}
