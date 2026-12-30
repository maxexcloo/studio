package promptlist

import (
	"encoding/json"
	"testing"
)

// A call for scenes without a prompt takes the person's words; with none to take, or no scenes, it stays as it is.
func TestSharingTakesThePersonsWords(t *testing.T) {
	for _, test := range []struct {
		args, latest, want string
		scenes             int
	}{
		{`{"prompt":""}`, "Dogs", `{"prompt":"Dogs"}`, 2},
		{`{"prompt":""}`, " ", `{"prompt":""}`, 2},
		{`{"prompt":""}`, "Dogs", `{"prompt":""}`, 0},
		{`{"prompts":["Cats"]}`, "Dogs", `{"prompts":["Cats"]}`, 2},
	} {
		if got := string(Sharing(json.RawMessage(test.args), test.scenes, test.latest)); got != test.want {
			t.Errorf("sharing(%s, %d, %q) = %s", test.args, test.scenes, test.latest, got)
		}
	}
}
