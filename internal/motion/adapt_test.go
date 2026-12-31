package motion

import (
	"testing"

	"github.com/maxexcloo/studio/internal/h3"
)

// A clip's pictures are called by name only where its numbers are the ones it opens and ends on; any other,
// as a character's is, is left out with the words that point to it.
func TestPlainNamesOnlyTheFramesAClipHas(t *testing.T) {
	const prompt = h3.FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] The woman shown in <Picture 1> meets the man shown in <Picture 3>, ending on <Picture 2>.\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	for _, c := range []struct {
		opening, closing bool
		want             string
	}{
		{true, true, "The woman shown in the opening image meets the man, ending on the closing image. Gulls."},
		{true, false, "The woman shown in the opening image meets the man, ending. Gulls."},
		{false, true, "The woman meets the man, ending. Gulls."},
	} {
		if got := Plain(prompt, c.opening, c.closing); got != c.want {
			t.Errorf("Plain(%t, %t) = %q, want %q", c.opening, c.closing, got, c.want)
		}
	}
}
