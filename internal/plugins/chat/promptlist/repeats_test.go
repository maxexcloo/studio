package promptlist

import (
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
)

// A new scene in a shared look passes, and a light rewording of an earlier scene doesn't.
func TestRepeatsTellsRewordingsFromNewScenes(t *testing.T) {
	t.Parallel()
	const ferry = "A night ferry crosses a calm bay under a full moon." + chattest.Style
	if got := Repeats("", nil, chattest.Series, ""); len(got) > 0 {
		t.Errorf("new scenes should pass: %v", got)
	}
	for i, prompt := range chattest.Reworded {
		if got := Repeats("", chattest.Series[i:i+1], []string{prompt}, ""); len(got) != 1 {
			t.Errorf("a rewording should be caught in a new thread: %q", prompt)
		}
		if got := Repeats("", chattest.Series, []string{prompt}, ""); len(got) != 1 {
			t.Errorf("a rewording should be caught once the thread has a look: %q", prompt)
		}
	}
	if got := Repeats("", chattest.Series, []string{chattest.Reworded[0], ferry, chattest.Reworded[3]}, ""); !slices.Equal(got, []int{0, 2}) {
		t.Errorf("rewordings of earlier prompts should be caught: %v", got)
	}
	if got := Repeats("", nil, []string{chattest.Series[0], chattest.Series[1], chattest.Reworded[1]}, ""); !slices.Equal(got, []int{2}) {
		t.Errorf("a rewording within one call should be caught: %v", got)
	}
	// The person's own words make no repeat, but the same prompt word for word is one.
	if got := Repeats("", chattest.Series, []string{ferry, " " + strings.ToUpper(chattest.Series[1])}, strings.Join(chattest.Series, " ")); !slices.Equal(got, []int{1}) {
		t.Errorf("only the exact repeat should be caught: %v", got)
	}
	// At low Variety prompts stay close, so only the same words are a repeat.
	if got := Repeats("low", chattest.Series, []string{chattest.Reworded[0], " " + strings.ToUpper(chattest.Series[1]), chattest.Reworded[3], chattest.Reworded[3]}, ""); !slices.Equal(got, []int{1, 3}) {
		t.Errorf("only exact repeats should be caught at low Variety: %v", got)
	}
}
