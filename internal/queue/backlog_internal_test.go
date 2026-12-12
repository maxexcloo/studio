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

func TestPoolBatchesFitTheSmallestMember(t *testing.T) {
	var catalogue struct{ Data []radiance.Model }
	// The pool's card states its routed member's batch, larger than the other member takes.
	if err := json.Unmarshal([]byte(`{"data":[
		{"id":"pool","virtual":true,"pool":["pool-fast","pool-1card"],"capabilities":{"image_max_batch":4}},
		{"id":"pool-fast","capabilities":{"image_max_batch":4}},
		{"id":"pool-1card","capabilities":{"image_max_batch":1}},
		{"id":"unstated","virtual":true,"pool":["cold"],"capabilities":{"image_max_batch":2}},
		{"id":"cold"}]}`), &catalogue); err != nil {
		t.Fatal(err)
	}
	cards := map[string]radiance.Model{}
	for _, card := range catalogue.Data {
		cards[card.ID] = card
	}
	for model, want := range map[string]int{"pool": 1, "pool-fast": 4, "pool-1card": 1, "unstated": 2, "missing": 0} {
		if got := batchLimit(cards, model); got != want {
			t.Errorf("%s takes %d images a request, want %d", model, got, want)
		}
	}
}
