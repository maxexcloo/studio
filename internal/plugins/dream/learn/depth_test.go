package learn

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestComparisonAxesKeepToProjectLimits(t *testing.T) {
	t.Parallel()
	f := func(v float64) *float64 { return &v }
	source := Base{Model: "a", Params: map[string]any{"num_inference_steps": 30.0, "guidance_scale": 5.0,
		"loras": []any{map[string]any{"name": "ink", "weight": 1.0}}}}
	names := func(axes []Axis) []string {
		var out []string
		for _, x := range axes {
			out = append(out, x.Name)
		}
		return out
	}
	all := ComparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"ink", "glow"}, "b": {"ink"}}, nil, Learnt{}, dreamtest.Seeded())
	if got := strings.Join(names(all), ","); got != "model,lora,strength,cfg" {
		t.Fatalf("every axis should be offered without limits: %s", got)
	}
	limited := ComparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"ink", "glow"}}, &wire.Project{Constraints: wire.Constraints{
		Models: []string{"a"}, NoLoRAs: true, Ranges: map[string]wire.Span{"steps": {Min: f(30), Max: f(30)}, "cfg": {Max: f(4)}},
	}}, Learnt{}, dreamtest.Seeded())
	if got := strings.Join(names(limited), ","); got != "cfg" {
		t.Fatalf("limits should drop the model and LoRA axes: %s", got)
	}
	for _, s := range limited[0].sides {
		if s.Params["guidance_scale"].(float64) > 4 {
			t.Fatalf("a side broke the guidance limit: %+v", s)
		}
	}
	if ComparisonAxes(source, []string{"b"}, nil, nil, Learnt{}, dreamtest.Seeded()) != nil {
		t.Fatal("a base whose model is not allowed cannot be compared")
	}
}

func TestPreferencesFromComparisons(t *testing.T) {
	t.Parallel()
	scores := map[string]float64{"lora:glow": 1, "strength:glow@0.8": .5, "steps:a:20": .4, "model:b": 2}
	params := map[string]any{}
	Prefer(params, "a", []string{"glow"}, Learnt{Scores: scores}, 0, Mix{}, dreamtest.Seeded())
	if got, _ := json.Marshal(params); string(got) != `{"loras":[{"name":"glow","weight":0.8}]}` {
		t.Fatalf("learnt preferences should shape the request, never its steps: %s", got)
	}
	scores["lora:ink"] = .5
	params = map[string]any{}
	Prefer(params, "a", []string{"glow", "ink"}, Learnt{Scores: scores}, 0, Mix{Used: map[string]int{"lora:glow": 20}, Made: 20}, dreamtest.Seeded())
	if got := Names(StackOf(params["loras"])); len(got) != 1 || got[0] != "ink" {
		t.Fatalf("a favoured LoRA making most of the latest images should give way: %v", got)
	}
}
