package preparing

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestASliderAddsOnlyTheWordForItsSide(t *testing.T) {
	t.Parallel()
	slider := json.RawMessage(`{"slider":{"positive":"tall","negative":"short"},"triggers":["height"]}`)
	for raw, want := range map[string][]string{`"height:0.8"`: {"tall"}, `"height:-1.5"`: {"short"}, `{"name":"height"}`: {"tall"}, `{"name":"height","strength":-0.5}`: {"short"}} {
		strength := provenance.LoRAsOf(map[string]json.RawMessage{"loras": json.RawMessage("[" + raw + "]")})[0].Strength
		if got, err := triggersOf(slider, strength); err != nil || !slices.Equal(got, want) {
			t.Fatalf("%s adds %v, want %v (%v)", raw, got, want, err)
		}
	}
	if got, _ := triggersOf(json.RawMessage(`{"triggers":["height"]}`), -1); !slices.Equal(got, []string{"height"}) {
		t.Fatalf("a LoRA that isn't a slider adds its words at any strength: %v", got)
	}
}
