package requests

import (
	"math/rand/v2"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
)

func TestTasteSteersTheMix(t *testing.T) {
	t.Parallel()
	lean := learn.Leaning{Steering: taste.Steering{On: true,
		Likes:    taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "liked"}, {Kind: "loras", ID: "ink"}}},
		Dislikes: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "Disliked"}}},
		Never:    taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "never", Never: true}, {Kind: "loras", ID: "grit", Never: true}}}}}
	m := learn.Mix{Lean: lean}
	picks := dreamtest.Draws(1000, func(rng *rand.Rand) string { return m.Model([]string{"liked", "plain", "disliked", "never"}, nil, rng) })
	if picks["never"] != 0 || picks["liked"] < picks["plain"] || picks["plain"] < picks["disliked"] {
		t.Errorf("the mix should favour liked models, lean away from disliked ones and never draw one marked never: %v", picks)
	}
	if got := m.Untried([]string{"grit"}, dreamtest.Seeded()); got != "" {
		t.Errorf("exploring should not try a LoRA marked never: %q", got)
	}
	loras := dreamtest.Draws(1000, func(rng *rand.Rand) string {
		return m.DrawLoRA([]string{"plain", "ink", "grit"}, func(string) float64 { return 1 }, rng)
	})
	if loras["grit"] != 0 || loras["ink"] <= loras["plain"] || loras["plain"] == 0 {
		t.Errorf("a liked LoRA should lead without winning every time, and one marked never stay out: %v", loras)
	}
	params := map[string]any{"loras": []any{map[string]any{"name": "grit", "weight": 1.0}, "ink:0.6"}}
	WithoutUnwanted(params, lean)
	if loras, _ := params["loras"].([]any); !slices.Equal(loras, []any{"ink:0.6"}) {
		t.Errorf("requests should drop LoRAs marked never: %v", params["loras"])
	}
}
