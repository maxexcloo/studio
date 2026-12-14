package chat

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

func TestAssistantArgumentsUseThePickedModels(t *testing.T) {
	generate := plugin.Tool{Generates: true, Routing: []string{"models", "tier"}}
	gen := generation{Allowed: true, Image: "picked-image", Video: "picked-video"}
	for _, c := range []struct{ name, in, want string }{
		{"generate", `{"prompt":"a","models":["other"]}`, `{"count":1,"models":["picked-image"],"prompt":"a"}`},
		{"generate", `{"prompt":"a","kind":"video","count":2}`, `{"count":2,"kind":"video","models":["picked-video"],"prompt":"a"}`},
		{"generate", `{"prompt":"a","references":[3]}`, `{"count":1,"prompt":"a","references":[3]}`},
	} {
		if got := string(assistantArguments(c.name, generate, json.RawMessage(c.in), gen)); got != c.want {
			t.Errorf("%s %s = %s, want %s", c.name, c.in, got, c.want)
		}
	}
}

func TestGenerationCost(t *testing.T) {
	tool := plugin.Tool{Generates: true}
	for _, c := range []struct {
		name, args    string
		jobs, results int
	}{
		{"generate", `{"prompts":["a","b","c"],"count":1}`, 3, 3},
		{"generate", `{"prompt":"a","prompts":["b"],"count":20}`, 2, 40},
		{"generate", `{"prompt":"a","kind":"video","count":2}`, 2, 2},
		{"reuse", `{"ids":[1,2],"count":3}`, 2, 6},
		{"more_like_this", `{"id":1}`, 2, 2},
		{"upscale", `{"id":1}`, 1, 1},
	} {
		if jobs, results := generationCost(c.name, tool, json.RawMessage(c.args)); jobs != c.jobs || results != c.results {
			t.Errorf("%s %s = %d jobs, %d results; want %d, %d", c.name, c.args, jobs, results, c.jobs, c.results)
		}
	}
}
