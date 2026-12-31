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
	m.Turns.Offered = map[string]int{"plain": 5, "ink": 4, "grit": 9}
	if got := m.NextLoRAs([]string{"plain", "ink", "grit"}, 3, dreamtest.Seeded()); !slices.Equal(got, []string{"ink", "plain"}) {
		t.Errorf("a liked LoRA should come up sooner, and one marked never stay out: %v", got)
	}
	params := map[string]any{"loras": []any{map[string]any{"name": "grit", "weight": 1.0}, "ink:0.6"}}
	WithoutUnwanted(params, lean)
	if loras, _ := params["loras"].([]any); !slices.Equal(loras, []any{"ink:0.6"}) {
		t.Errorf("requests should drop LoRAs marked never: %v", params["loras"])
	}
}
