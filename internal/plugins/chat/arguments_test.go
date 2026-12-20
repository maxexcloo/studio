package chat

import (
	"encoding/json"
	"testing"
)

func TestAssistantArgumentsKeepNamedModelsAndMakeOne(t *testing.T) {
	for _, c := range []struct{ name, in, want string }{
		{"generate", `{"prompt":"a","models":["named"]}`, `{"count":1,"models":["named"],"prompt":"a"}`},
		{"generate", `{"prompt":"a","model":"named"}`, `{"count":1,"models":["named"],"prompt":"a"}`},
		{"generate", `{"prompt":"a"}`, `{"count":1,"prompt":"a"}`},
		{"generate", `{"prompt":"a","kind":"video","count":2}`, `{"count":2,"kind":"video","prompt":"a"}`},
	} {
		if got := string(assistantArguments(c.name, json.RawMessage(c.in))); got != c.want {
			t.Errorf("%s %s = %s, want %s", c.name, c.in, got, c.want)
		}
	}
}
