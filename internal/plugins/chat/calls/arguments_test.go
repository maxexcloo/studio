package calls

import (
	"encoding/json"
	"slices"
	"testing"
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
