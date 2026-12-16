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
