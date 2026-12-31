package motion

import (
	"testing"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/store/models"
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
		{true, false, "The woman shown in the opening image meets the man. Gulls."},
		{false, true, "The woman meets the man. Gulls."},
	} {
		if got := Plain(prompt, c.opening, c.closing); got != c.want {
			t.Errorf("Plain(%t, %t) = %q, want %q", c.opening, c.closing, got, c.want)
		}
	}
}

// A prompt with only some of the sections' format is still not one for a model that takes prose, and its
// speech, sound and silence read as prose once it is taken out.
func TestAPartOfTheFormatIsStillTheFormat(t *testing.T) {
	for prompt, want := range map[string]string{
		"[Shot 1] A gull lands.": "A gull lands.",
		"A gull lands.\n\noverall_soundscape: N/A.\n\nnon_diegetic_music: A slow accordion.": "A gull lands. A slow accordion.",
		"The mate (S1) says: <d>[Mandarin Chinese] Tide.</d>, then turns.":                   `The mate says: "Tide.", then turns.`,
	} {
		if Adapted(prompt, models.Prompting{}) || FormProblem(prompt, models.Prompting{}) == "" {
			t.Errorf("%q should not pass for prose", prompt)
		}
		if got := Plain(prompt, false, false); got != want {
			t.Errorf("Plain(%q) = %q, want %q", prompt, got, want)
		}
	}
	if !Adapted("A sign reads [Red] over the door.", models.Prompting{}) {
		t.Error("words in brackets are no format")
	}
}
