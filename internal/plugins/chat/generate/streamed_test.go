package generate

import "testing"

func TestReadCallCountsFinishedPrompts(t *testing.T) {
	t.Parallel()
	for arguments, want := range map[string]int{
		``:                                     0,
		`{"title":"prompts"`:                   0,
		`{"title":"A","prompts":["one","tw`:    1,
		`{"title":"A","prompts":["one","two"`:  2,
		`{"prompts":["one"],"models":["a","b"`: 1,
		`{"settings":{"prompts":["x"]}`:        0,
	} {
		if got := len(ReadCall(arguments).Prompts); got != want {
			t.Errorf("%s holds %d, want %d", arguments, got, want)
		}
	}
}
