package store

import "testing"

func TestMediaFallbackReadsMessageOrLegacyModel(t *testing.T) {
	for params, want := range map[string]string{
		`{"fallbackFrom":{"model":"grok-imagine-image","reason":"quota","message":"Cloud limit reached, ran locally on qwen-image"}}`: "Cloud limit reached, ran locally on qwen-image",
		`{"fallbackFrom":{"provider":"xai","model":"grok-imagine-image","reason":"Content moderated"}}`:                               "Ran locally instead of grok-imagine-image: Content moderated",
		`{"fallbackFrom":{"model":"grok-imagine-video"}}`:                                                                             "Ran locally instead of grok-imagine-video",
		`{"seed":7}`:             "",
		`{"fallbackFrom":"odd"}`: "",
	} {
		if got := fallback([]byte(params)); got != want {
			t.Errorf("%s: got %q, want %q", params, got, want)
		}
	}
}
