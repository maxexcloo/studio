package h3

import (
	"strings"
	"testing"
)

const clip = "integrated_multimodal_description: [Shot 1] Live-action, she walks.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"

func TestShownIsWhatAPersonReads(t *testing.T) {
	for prompt, want := range map[string]string{
		"A red fox in snow, soft light":                                        "",
		FirstFrame + "\n\n" + clip:                                             "Live-action, she walks.",
		"The fisherman (S1) says: <d>[English] Tide's turning.</d> He smiles.": "The fisherman says: Tide's turning. He smiles.",
		FirstFrame + "\n\n" + strings.Replace(clip, "she walks", "the woman shown in <Picture 1>, walking", 1): "Live-action, the woman, walking.",
	} {
		if got := Shown(prompt); got != want {
			t.Errorf("Shown(%q) = %q, want %q", prompt, got, want)
		}
	}
}

// A picture's model is told what a clip shows, with no words to draw as lettering and no pictures it
// isn't given.
func TestStillLeavesOutWhatAPictureCannotShow(t *testing.T) {
	sections := func(text string) string {
		return FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] " + text + "\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	}
	for prompt, want := range map[string]string{
		"a sign reading \"Bait\"": "a sign reading \"Bait\"",
		sections("Live-action, a medium shot of the woman shown in <Picture 1>, walking."):              "Live-action, a medium shot of the woman, walking.",
		sections("The gull of <Picture 1> lands."):                                                      "The gull lands.",
		sections("Continuing from <Picture 12> in one take, she turns."):                                "Continuing in one take, she turns.",
		sections("The fisherman in a dry voice (S1) says: <d>[English] Tide's turning.</d> He smiles."): "The fisherman in a dry voice speaks. He smiles.",
		sections("He (S1) says: <d>[English] Now!</d>, and the mate (S2) says: <d>[English] Aye.</d>"):  "He speaks, and the mate speaks.",
	} {
		if got := Still(prompt); got != want {
			t.Errorf("Still(%q) = %q, want %q", prompt, got, want)
		}
	}
}

// What stands ahead of the sections moves into the description, in order, and once.
func TestSettlePutsWordsWhereTheModelReadsThem(t *testing.T) {
	const appearance = "Mara, a tall woman"
	whole := strings.Replace(clip, "[Shot 1] ", "[Shot 1] Noor, a cook. Mara, a tall woman. ", 1)
	for prompt, want := range map[string]string{
		"on a beach": "on a beach",
		clip:         clip,
		"Noor, a cook\n\n" + appearance + "\n\n" + clip:  whole,
		appearance + "\n\n" + FirstFrame + "\n\n" + clip: FirstFrame + "\n\n" + strings.Replace(clip, "[Shot 1] ", "[Shot 1] Mara, a tall woman. ", 1),
	} {
		if got := Settle(prompt); got != want || Settle(got) != got {
			t.Errorf("Settle(%q) = %q, want %q", prompt, got, want)
		}
	}
}

func TestAppendKeepsTheSoundLast(t *testing.T) {
	for prompt, want := range map[string]string{
		"a boat": "a boat, at dusk",
		clip:     strings.Replace(clip, "she walks.", "she walks. at dusk", 1),
	} {
		if got := Append(prompt, " at dusk "); got != want {
			t.Errorf("Append(%q) = %q, want %q", prompt, got, want)
		}
	}
}

func TestDescriptiveDropsTheFormat(t *testing.T) {
	prompt := FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, a fisherman mends a net. [Shot 2] At 00:03.000, the old fisherman (S1) says: <d>[English] Tide's turning.</d>\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	got := strings.Join(strings.Fields(Descriptive(prompt)), " ")
	if want := "Live-action, a fisherman mends a net. the old fisherman says: Tide's turning. Gulls. N/A"; got != want {
		t.Errorf("Descriptive = %q, want %q", got, want)
	}
}

// Trigger words a LoRA put ahead of the writer's line go into the description, so one line, not two,
// says which picture the clip opens on.
func TestAlignedLeavesOneLineBehindTriggerWords(t *testing.T) {
	led := strings.Replace(clip, "[Shot 1] ", "[Shot 1] ohwx, glow. ", 1)
	for prompt, want := range map[string]string{
		FirstFrame + "\n\n" + clip:                    clip,
		"ohwx, glow, " + FirstFrame + "\n\n" + clip:   led,
		"ohwx, glow, " + FirstFrame + "\n\nshe walks": "ohwx, glow, she walks",
		"ohwx, glow, she walks":                       "ohwx, glow, she walks",
	} {
		if got := Aligned(prompt, true, false, 0, 0); got != FirstFrame+"\n\n"+want {
			t.Errorf("Aligned(%q) = %q, want it to end %q", prompt, got, want)
		}
	}
}
