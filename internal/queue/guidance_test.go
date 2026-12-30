package queue

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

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
