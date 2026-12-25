package queue

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A negative prompt is offered only where the model applies one: as its card says, else where
// the Library's default guidance is above 1, and never when unknown.
func TestNegativePromptOnlyWhereTheModelGuides(t *testing.T) {
	t.Parallel()
	model := func(card string) radiance.Model {
		var m radiance.Model
		if err := json.Unmarshal([]byte(`{"id":"m","capabilities":{"image_generation":true`+card+`}}`), &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	offers := func(c Capabilities) bool {
		valid, _ := c.Patch(map[string]json.RawMessage{"negative_prompt": json.RawMessage(`"blur"`)})
		_, ok := valid["negative_prompt"]
		return ok
	}
	guided := model(`,"image_negative_prompt":true,"image_default_guidance":4.5,"image_default_steps":28`)
	if c := ModelCapabilities(guided); !c.Negative || c.Guidance != 4.5 || c.DefaultSteps != 28 || !offers(c) {
		t.Fatalf("a guided model's card: %+v", c)
	}
	distilled := model(`,"image_negative_prompt":false,"image_fixed_steps":4`)
	if c := ModelCapabilities(distilled).WithLibraryGuidance(distilled, 5); c.Negative || c.FixedSteps != 4 || offers(c) {
		t.Fatalf("the card's no outweighs the Library: %+v", c)
	}
	stated := model(`,"image_negative_prompt":false,"image_guidance_off":0`)
	if c := ModelCapabilities(stated).WithLibraryGuidance(stated, 1); !c.Negative {
		t.Fatalf("guidance past the card's off value applies a negative prompt: %+v", c)
	}
	raised := model(`,"image_negative_prompt":true,"image_guidance_off":1`)
	if c := ModelCapabilities(raised).WithLibraryGuidance(raised, 1); c.Negative {
		t.Fatalf("guidance at the card's off value applies none: %+v", c)
	}
	unknown := model("")
	if c := ModelCapabilities(unknown); c.Negative || offers(c) || slices.Contains(c.settings(), "negative_prompt") {
		t.Fatalf("an unknown model offered a negative prompt: %+v", c)
	}
	if c := ModelCapabilities(unknown).WithLibraryGuidance(unknown, 3.5); !c.Negative {
		t.Fatalf("the Library's default guidance did not stand in for the card: %+v", c)
	}
}

// Radiance refuses guidance past a model's off value without a negative prompt, so such a request
// names an empty one, unless it names its own or the model, guided by default, has one.
func TestGuidanceNamesANegativePrompt(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ card, sent, want string }{
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"guidance_scale":3}`, `""`},
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"true_cfg_scale":3}`, `""`},
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"guidance_scale":1}`, ``},
		{`"image_negative_prompt":false,"image_guidance_off":0`, `{"guidance_scale":1}`, `""`},
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"guidance_scale":3,"negative_prompt":"blur"}`, `"blur"`},
		{`"image_negative_prompt":true,"image_guidance_off":1`, `{"guidance_scale":3}`, ``},
		{`"image_generation":true`, `{"guidance_scale":3}`, `""`},
		{`"image_negative_prompt":false`, `{"guidance_scale":3}`, ``},
		{`"image_generation":true`, `{"prompt":"a"}`, ``},
	} {
		var card radiance.Model
		request := map[string]json.RawMessage{}
		if err := json.Unmarshal([]byte(`{"capabilities":{`+c.card+`}}`), &card); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(c.sent), &request); err != nil {
			t.Fatal(err)
		}
		if nameNegative(request, card); string(request["negative_prompt"]) != c.want {
			t.Fatalf("%s on %s sent negative_prompt %s, want %s", c.sent, c.card, request["negative_prompt"], c.want)
		}
	}
}
