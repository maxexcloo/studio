package radiance

import (
	"slices"
	"testing"
)

// Every model Studio may run, served, pooled or from the cloud, comes to the key its family's
// prompting guide is filed under.
func TestKinFindsEachFamilysGuide(t *testing.T) {
	t.Parallel()
	card := func(id, family string, pool ...string) Model {
		m := Model{ID: id, Pool: pool}
		m.Metadata.FamilyName = family
		return m
	}
	models := []Model{
		card("painter-q8", "painter"), card("editor-q8", "painter-edit"), card("clip-q8", "clip"), card("plain", ""),
		card("named-pool", "sketch", "sketch-a", "sketch-b"), card("sketch-a", ""), card("sketch-b", ""),
		card("bare-pool", "", "ink-a", "ink-b"), card("ink-a", "ink"), card("ink-b", ""),
	}
	for id, want := range map[string][]string{
		"painter-q8": {"painter"}, "editor-q8": {"painter-edit"}, "clip-q8": {"clip"}, "plain": {"plain"},
		"named-pool": {"sketch"}, "sketch-a": {"sketch"}, "bare-pool": {"ink"}, "ink-a": {"ink"}, "ink-b": {"ink"},
		"grok-imagine-image-2.0":        {"grok-imagine"},
		"grok-imagine-video-1.5":        {"grok-imagine"},
		"cloud/x-ai/grok-imagine-video": {"cloud/x-ai/grok-imagine-video", "grok-imagine"},
		"gpt-image-1":                   {"gpt-image-1", "gpt-image"},
		"cloud/openai/gpt-image-1.5":    {"cloud/openai/gpt-image-1.5", "gpt-image"},
		"black-forest-labs/flux.2-pro":  {"black-forest-labs/flux.2-pro", "flux"},
		"fal-ai/veo3/fast":              {"fal-ai/veo3/fast", "veo"},
		"veo-3.1":                       {"veo-3.1", "veo"},
		"sora-2":                        {"sora-2", "sora"},
		"wan2.5-t2v":                    {"wan2.5-t2v", "wan2"},
		"luma/photon-1":                 {"luma/photon-1", "photon"},
		"custom-painter-2":              {"custom-painter-2", "custom-painter"},
	} {
		if got := Kin(models, id); !slices.Equal(got, want) {
			t.Errorf("%s files its guide under %q, want %q", id, got, want)
		}
	}
}
