package writer

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// Two cloud models of one maker share a guide, so a comparison of them keeps one prompt.
func TestAComparisonAdaptsOnlyBetweenFamilies(t *testing.T) {
	t.Parallel()
	for target, want := range map[string]int{"grok-imagine-image-2.0": 0, "gpt-image-2": 1} {
		services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A lantern, in fog."}`)
		c := wire.Card{Prompt: "A lantern in fog."}
		c.Inputs, _ = json.Marshal(wire.Inputs{Sides: []wire.Side{{Model: "grok-imagine-image"}, {Model: target}}})
		if err := New(&core.Service{Services: services}).WriteComparisonPrompts(t.Context(), a, &c, "grok-imagine-image", nil); err != nil {
			t.Fatal(err)
		}
		if len(*sent) != want {
			t.Errorf("comparing with %s asked for %d prompts, want %d", target, len(*sent), want)
		}
	}
}
