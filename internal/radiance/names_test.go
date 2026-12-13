package radiance

import "testing"

func TestModelNamesReadAsPeopleWrite(t *testing.T) {
	for id, want := range map[string]string{
		"fasth3-8-step-v2-i8":       "FastH3 8-Step V2 I8",
		"kromafine-turbo-v1.0-iq8r": "KromaFine Turbo V1.0 (IQ8R)",
		"flux-3-image-klein-iq8r":   "Flux 3 Image Klein (IQ8R)",
		"qwen-image":                "Qwen Image",
		"qwen3.5-27b":               "Qwen 3.5 27B",
		"kandinsky-imagesr-2":       "Kandinsky ImageSR 2",
		"seedvr2-3b-video":          "SeedVR2 3B Video",
	} {
		if got := ModelName(id); got != want {
			t.Errorf("%s: %q, want %q", id, got, want)
		}
	}
}
