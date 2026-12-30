package characters

import "testing"

// A prompt starts with their appearance once, where its format takes it.
func TestAPromptStartsWithTheirAppearance(t *testing.T) {
	t.Parallel()
	mara := Character{Name: "Mara", Appearance: "a tall woman with short silver hair"}
	if got := mara.Prompt("walking on a beach"); got != "a tall woman with short silver hair\n\nwalking on a beach" || mara.Prompt(got) != got {
		t.Fatalf("prompt: %q", got)
	}
	h3 := "integrated_multimodal_description: [Shot 1] Live-action, she walks.\n\noverall_soundscape: Waves."
	if got := mara.Prompt(h3); got != "integrated_multimodal_description: [Shot 1] a tall woman with short silver hair. Live-action, she walks.\n\noverall_soundscape: Waves." || mara.Prompt(got) != got {
		t.Fatalf("H3 prompt: %q", got)
	}
}
