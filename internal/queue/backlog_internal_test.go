package queue

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestBacklogMemberTakesOnlyWhatItsCardFits(t *testing.T) {
	var card radiance.Model
	if err := json.Unmarshal([]byte(`{"id":"pool-fast","capabilities":{"image_generation":true,"image_edit":true,
		"image_max_ref_images":3,"image_max_output_pixels":1048576,"loras":false}}`), &card); err != nil {
		t.Fatal(err)
	}
	for request, want := range map[string]bool{
		`{"prompt":"x"}`:                          true,
		`{"size":"1024x1024"}`:                    true,
		`{"size":"1024x1536"}`:                    false,
		`{"images":[{},{},{}]}`:                   true,
		`{"images":[{},{},{},{}]}`:                false,
		`{"loras":[{"name":"ink","weight":0.8}]}`: false,
	} {
		var parsed map[string]json.RawMessage
		if err := json.Unmarshal([]byte(request), &parsed); err != nil {
			t.Fatal(err)
		}
		if got := memberFits(card, parsed); got != want {
			t.Errorf("%s fits %v, want %v", request, got, want)
		}
	}
}
