package chat

import (
	"encoding/json"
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
		if got := string(assistantArguments(c.name, json.RawMessage(c.in))); got != c.want {
			t.Errorf("%s %s = %s, want %s", c.name, c.in, got, c.want)
		}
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
		if got := unclear(args); got != want {
			t.Errorf("unclear(%s) = %v", args, got)
		}
	}
}
