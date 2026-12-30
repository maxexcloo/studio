package requests

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestFitModelParamsProtectsGuidanceAndScalesSize(t *testing.T) {
	t.Parallel()
	moss := capability.Set{DefaultSize: "1536x1536", SizeMultiple: 16, GuidanceRange: []float64{2.5, 4}}
	params := map[string]any{"guidance_scale": 0.0, "size": "832x1248"}
	FitModelParams(params, moss, true)
	if _, set := params["guidance_scale"]; set {
		t.Fatalf("out-of-range guidance should be cleared, got %v", params["guidance_scale"])
	}
	w, h := radiance.Size(params["size"].(string))
	if w*h < 1800000 || w >= h {
		t.Fatalf("expected portrait size scaled to ~1536x1536 pixel budget, got %s", params["size"])
	}
	noct := capability.Set{DefaultSize: "1024x1536", SizeMultiple: 32, GuidanceRange: []float64{1, 1}}
	params = map[string]any{"guidance_scale": 3.0, "size": "1248x1872"}
	FitModelParams(params, noct, true)
	if _, set := params["guidance_scale"]; set {
		t.Fatalf("CFG 3 should not leak onto CFG-1 model, got %v", params["guidance_scale"])
	}
	w, h = radiance.Size(params["size"].(string))
	if w%32 != 0 || h%32 != 0 || w >= h {
		t.Fatalf("expected portrait multiple-of-32 size, got %s", params["size"])
	}
}
