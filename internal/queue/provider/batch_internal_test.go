package provider

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestPoolBatchesFitTheSmallestMember(t *testing.T) {
	t.Parallel()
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

// A 4-step variant's Lightning adapter stays when a request adds its own LoRA, without doubling one
// the request already names.
func TestRequestLoRAsKeepTheCardDefaults(t *testing.T) {
	t.Parallel()
	var card radiance.Model
	if err := json.Unmarshal([]byte(`{"id":"fast","request_defaults":{"loras":[{"name":"lightning","weight":1}]}}`), &card); err != nil {
		t.Fatal(err)
	}
	for sent, want := range map[string]string{
		`["style:0.8"]`:                       `["lightning:1","style:0.8"]`,
		`["lightning:0.5"]`:                   `["lightning:0.5"]`,
		`[{"name":"style","weight":0.8}]`:     `["lightning:1",{"name":"style","weight":0.8}]`,
		`[{"name":"lightning","weight":0.5}]`: `[{"name":"lightning","weight":0.5}]`,
		``:                                    ``,
	} {
		request := map[string]json.RawMessage{}
		if sent != "" {
			request["loras"] = json.RawMessage(sent)
		}
		keepDefaultLoRAs(request, card)
		if got := string(request["loras"]); got != want {
			t.Errorf("sent %s, got %s, want %s", sent, got, want)
		}
	}
}

func TestBatchesSplitAtTheCardLimit(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		n, limit int
		want     []int
	}{{4, 0, []int{4}}, {4, 4, []int{4}}, {4, 1, []int{1, 1, 1, 1}}, {5, 2, []int{2, 2, 1}}} {
		if got := batches(c.n, c.limit); !slices.Equal(got, c.want) {
			t.Errorf("batches(%d, %d) = %v, want %v", c.n, c.limit, got, c.want)
		}
	}
}
