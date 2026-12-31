package calls

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestAssistantArgumentsKeepNamedModelsAndMakeOne(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ name, in, want string }{
		{"generate", `{"prompt":"a","models":["named"]}`, `{"count":1,"models":["named"],"prompt":"a"}`},
		{"generate", `{"prompt":"a","model":"named"}`, `{"count":1,"models":["named"],"prompt":"a"}`},
		{"generate", `{"prompt":"a","model":["one","two"]}`, `{"count":1,"models":["one","two"],"prompt":"a"}`},
		{"generate", `{"prompt":"a","model":[]}`, `{"count":1,"prompt":"a"}`},
		{"generate", `{"prompt":"a","loras":""}`, `{"count":1,"prompt":"a"}`},
		{"generate", `{"prompt":"a","loras":"None"}`, `{"count":1,"prompt":"a"}`},
		{"generate", `{"prompt":"a","loras":[{"name":"soft"}]}`, `{"count":1,"loras":[{"name":"soft"}],"prompt":"a"}`},
		{"generate", `{"prompt":"a"}`, `{"count":1,"prompt":"a"}`},
		{"generate", `{"prompt":"a","kind":"video","count":2}`, `{"count":2,"kind":"video","prompt":"a"}`},
	} {
		if got := string(Tidied(c.name, json.RawMessage(c.in))); got != c.want {
			t.Errorf("%s %s = %s, want %s", c.name, c.in, got, c.want)
		}
	}
}

// Chat's model writes each prompt itself: it is offered nothing that leaves one to Studio, and prompts come
// last, as each queues once it is written.
func TestChatIsOfferedOnlyPromptsItWrites(t *testing.T) {
	t.Parallel()
	offered := chatSchema(json.RawMessage(`{"type":"object","properties":{"prompt":{"type":"string"},"prompts":{"type":"array"},"total":{"type":"integer"},"models":{"type":"array"}}}`))
	var schema struct{ Properties json.RawMessage }
	if err := json.Unmarshal(offered, &schema); err != nil {
		t.Fatal(err)
	}
	if names, _ := ordered(schema.Properties); !slices.Equal(names, []string{"models", "repeat", "same_person", "prompt", "total", "prompts"}) {
		t.Errorf("offered %q", names)
	}
}

func TestACallNamingAnArgumentTwiceIsRefused(t *testing.T) {
	t.Parallel()
	for args, want := range map[string]bool{
		`{"action":"status","id":1}`:             false,
		`{"action":"restart","Action":"status"}`: true,
		`{"group":{"all":false,"All":true}}`:     true,
		`{"action":"restart"}{}`:                 true,
		`not JSON`:                               true,
		``:                                       false,
	} {
		if got := Unclear(args); got != want {
			t.Errorf("unclear(%s) = %v", args, got)
		}
	}
}

// Each reply sends every tool offered, so the longest go without the arguments few requests need, which they name,
// until the model finds the tool.
func TestRareArgumentsAreOfferedOnceFound(t *testing.T) {
	t.Parallel()
	tools := map[string]plugin.Tool{"generate": {Description: "Queue generation.", InputSchema: plugin.Schema(`"prompt":{"type":"string"},"steps":{"type":"integer"},"song":{"type":"integer"}`, "")}}
	for i := range fewTools {
		tools[fmt.Sprintf("extra_%d", i)] = plugin.Tool{Description: "Extra.", InputSchema: plugin.Schema("", "")}
	}
	s := New(&assistant.Service{Services: plugin.Services{Tools: tools}}, nil)
	offered := func(found ...string) (tool radiance.ToolDefinition, searchable map[string]plugin.Tool) {
		t.Helper()
		step := s.Offer(accounts.Account{}, radiance.Capabilities{Tools: true}, true, nil, found, true)
		seen := 0
		for _, o := range step.Offered {
			if o.Function.Name == "generate" {
				tool, seen = o.Function, seen+1
			}
		}
		if seen != 1 || step.Usable["generate"].Description != "Queue generation." || slices.Contains(step.DeferredBuiltins, "generate") {
			t.Fatalf("generate is offered %d times: %+v", seen, step.DeferredBuiltins)
		}
		return tool, step.Searchable
	}
	tool, searchable := offered()
	if names := string(tool.Parameters); strings.Contains(names, `"steps"`) || strings.Contains(names, `"song"`) || !strings.Contains(names, `"prompt"`) ||
		!strings.Contains(tool.Description, "It also takes song, steps:") {
		t.Errorf("offered %q with %s", tool.Description, names)
	}
	var found []string
	for _, query := range []string{"generate", "sampling steps"} {
		found = nil
		args, _ := json.Marshal(map[string]string{"query": query})
		if find(searchable, string(args), &found); !slices.Equal(found, []string{"generate"}) {
			t.Errorf("%q found %q", query, found)
		}
	}
	if tool, _ = offered(found...); !strings.Contains(string(tool.Parameters), `"steps"`) || tool.Description != "Queue generation." {
		t.Errorf("found, it is offered as %q with %s", tool.Description, tool.Parameters)
	}
}
