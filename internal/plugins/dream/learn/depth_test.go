package learn

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

func TestAnIdeaOffersEveryAxis(t *testing.T) {
	t.Parallel()
	source := Base{Model: "a", Params: map[string]any{"num_inference_steps": 30.0, "guidance_scale": 5.0}}
	var names []string
	for _, x := range ComparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"ink", "glow"}, "b": {"ink"}}, Learnt{}, dreamtest.Seeded()) {
		names = append(names, x.Name)
	}
	if got := strings.Join(names, ","); got != "model,lora,strength,cfg" {
		t.Fatalf("every axis should be offered: %s", got)
	}
	if ComparisonAxes(source, []string{"b"}, nil, Learnt{}, dreamtest.Seeded()) != nil {
		t.Fatal("a base whose model is not allowed cannot be compared")
	}
}

func TestPreferencesFromComparisons(t *testing.T) {
	t.Parallel()
	scores := map[string]float64{"lora:glow": 1, "strength:glow@0.8": .5, "steps:a:20": .4, "model:b": 2, "cfg:a:3": 1}
	params := map[string]any{}
	Prefer(params, "a", Learnt{Scores: scores})
	if got, _ := json.Marshal(params); string(got) != `{"guidance_scale":3}` {
		t.Fatalf("learnt guidance should shape the request, never its steps or LoRAs: %s", got)
	}
	if got := (Learnt{Scores: scores}).Favoured("glow"); got.Weight != .8 {
		t.Fatalf("a LoRA should run at the strength comparisons favour: %v", got)
	}
}
