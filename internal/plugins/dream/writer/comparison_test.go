package writer

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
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

// A prose clip made again on a cloud model Radiance doesn't list is written to that model, but not for
// another of its own maker's.
func TestARemasterIsWrittenForAnUnlistedCloudModel(t *testing.T) {
	t.Parallel()
	for source, want := range map[string]bool{"ltx-2.5": true, "grok-imagine-video": false} {
		services, a, sent := dreamtest.FakeChat(t, "resident", dreamtest.Written("She walks down the timber pier."))
		s := New(&core.Service{Services: services})
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		c := wire.Card{Kind: "video", Source: "remaster", Prompt: "She walks down the pier.", Inputs: json.RawMessage(`{"model":"grok-imagine-video-1.5"}`)}
		if err := s.WriteRemasterPrompt(t.Context(), a, &c, source, nil); err != nil || len(*sent) > 0 != want {
			t.Errorf("a clip from %s was written again %t, want %t: %v", source, len(*sent) > 0, want, err)
		}
	}
}
