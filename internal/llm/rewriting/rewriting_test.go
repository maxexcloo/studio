package rewriting

import (
	"strings"
	"testing"
)

// Adapting a prompt changes its form, never where it is set or who is in it.
func TestAdaptingInventsNoSetting(t *testing.T) {
	t.Parallel()
	for _, want := range []string{"every fact stays as specific as it is", "nothing is dropped or added", "unsaid stays unsaid"} {
		if !strings.Contains(instructions[Adapt], want) {
			t.Errorf("the adapt instruction doesn't say %q", want)
		}
	}
}
