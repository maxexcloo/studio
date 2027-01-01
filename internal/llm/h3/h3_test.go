package h3

import (
	"fmt"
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
		sections("Live-action, a medium shot of the woman shown in <Picture 1>, walking."):                                   "Live-action, a medium shot of the woman, walking.",
		sections("The gull of <Picture 1> lands."):                                                                           "The gull lands.",
		sections("Continuing from <Picture 12> in one take, she turns."):                                                     "Continuing in one take, she turns.",
		sections("The fisherman in a dry voice (S1) says: <d>[English] Tide's turning.</d> He smiles."):                      "The fisherman in a dry voice speaks. He smiles.",
		sections("He (S1) says: <d>[English] Now!</d>, and the mate (S2) says: <d>[English] Aye.</d>"):                       "He speaks, and the mate speaks.",
		sections("Continuing directly from <Picture 1> in one take, he turns, ending on the composition <Picture 2> shows."): "Continuing in one take, he turns.",
		sections("He (S1) says: <d>[English] Go!</d> and runs."):                                                             "He speaks and runs.",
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
	if want := "Live-action, a fisherman mends a net. the old fisherman says: Tide's turning. Gulls."; got != want {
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

// A prompt as it was sent, with a line for whichever pictures it had, describes the same without it, and
// goes again with one line that names the pictures the clip has now.
func TestASentPromptGoesAgainWithOneLine(t *testing.T) {
	t.Parallel()
	pictured := func(first, last string) string {
		return strings.Replace(strings.Replace(clip, "she walks.", "she walks from "+first+" to "+last+".", 1), " to .", ".", 1)
	}
	for name, c := range map[string]struct {
		start, end bool
		had, has   int
		again      string
	}{
		"start, more references":    {true, false, 1, 2, pictured("<Picture 3>", "")},
		"start, no references left": {true, false, 2, 0, pictured("<Picture 1>", "")},
		"both, more references":     {true, true, 0, 2, pictured("<Picture 3>", "<Picture 4>")},
		"both, the same":            {true, true, 1, 1, pictured("<Picture 2>", "<Picture 3>")},
		"end, more references":      {false, true, 0, 1, pictured("<Picture 2>", "")},
	} {
		first, last := fmt.Sprintf("<Picture %d>", c.had+1), ""
		if c.start && c.end {
			last = fmt.Sprintf("<Picture %d>", c.had+2)
		}
		sent := Aligned(pictured(first, last), c.start, c.end, c.had, 5)
		if got := Descriptive(sent); strings.Contains(got, "target video") {
			t.Errorf("%s: describes %q", name, got)
		}
		if got := Shown(sent); strings.Contains(got, "target video") || !strings.Contains(got, "she walks") {
			t.Errorf("%s: shows %q", name, got)
		}
		got := Aligned(sent, c.start, c.end, c.has, 5)
		if _, body, _ := strings.Cut(got, "\n\n"); body != c.again || strings.Count(got, "target video") > 3 || !Led(got) && got[:len(FirstFrame)] != FirstFrame {
			t.Errorf("%s: went again as %q, want it to end %q", name, got, c.again)
		}
	}
}

// The picture a clip ends on belongs to its last shot, also when a prompt goes again after a change to its shots.
func TestTheEndPictureIsTheLastShots(t *testing.T) {
	t.Parallel()
	cut := strings.Replace(clip, "she walks.", "she walks. [Shot 2] At 00:03.000, the camera cuts to her feet.", 1)
	for name, c := range map[string]struct {
		prompt string
		start  bool
		want   string
	}{
		"both, one shot":              {clip, true, "Picture 2 (from Shot 1) aligns with the 5.00-second mark"},
		"both, two shots":             {cut, true, "Picture 2 (from Shot 2) aligns with the 5.00-second mark"},
		"both, sent with a shot more": {strings.Replace(Aligned(cut, true, true, 0, 5), "[Shot 2]", "", 1), true, "Picture 2 (from Shot 1) aligns with the 5.00-second mark"},
		"end, two shots":              {cut, false, "<Picture 1> (from [Shot 2]) aligns with the 5.00-second mark"},
		"end, sent with a shot more":  {strings.Replace(Aligned(cut, false, true, 0, 5), "[Shot 2] At", "At", 1), false, "<Picture 1> (from [Shot 1]) aligns with the 5.00-second mark"},
		"end, no shots":               {"she walks", false, "<Picture 1> (from [Shot 1]) aligns with the 5.00-second mark"},
	} {
		if line, _, _ := strings.Cut(Aligned(c.prompt, c.start, true, 0, 5), "\n"); !strings.Contains(line, c.want) {
			t.Errorf("%s: %q lacks %q", name, line, c.want)
		}
	}
}

// A label is read however a writer dresses it, and a section from a field of its own only where the prompt lacks it.
func TestSectionedReadsSectionsWhereverTheyAreGiven(t *testing.T) {
	t.Parallel()
	description, sound, music := "integrated_multimodal_description: [Shot 1] Live-action, she walks.", "overall_soundscape: Waves.", "non_diegetic_music: N/A"
	for name, c := range map[string]struct {
		prompt string
		fields map[string]string
		want   string
	}{
		"as asked":              {clip, nil, clip},
		"prompt over a field":   {clip, map[string]string{"overall_soundscape": "Gulls."}, clip},
		"bold":                  {"**integrated_multimodal_description:** [Shot 1] Live-action, she walks.\n\n**overall_soundscape**: Waves.\n\n**non_diegetic_music:** N/A", nil, clip},
		"headings":              {"## integrated_multimodal_description: [Shot 1] Live-action, she walks.\n\n## overall_soundscape: Waves.\n\n## non_diegetic_music: N/A", nil, clip},
		"another case":          {"Integrated Multimodal Description: [Shot 1] Live-action, she walks.\n\nOverall_Soundscape: Waves.\n\nNon-Diegetic Music: N/A", nil, clip},
		"two fields":            {description, map[string]string{"overall_soundscape": "Waves.", "non_diegetic_music:": "N/A"}, clip},
		"a field with a label":  {description, map[string]string{"overall_soundscape": sound, "non_diegetic_music": music}, clip},
		"a field with two":      {description, map[string]string{"Overall Soundscape": "Waves.\n\n" + music}, clip},
		"a field in the middle": {description + "\n\n" + music, map[string]string{"overall_soundscape": "Waves."}, clip},
		"no prompt":             {"", map[string]string{"integrated_multimodal_description": "[Shot 1] Live-action, she walks.", "overall_soundscape": "Waves.", "non_diegetic_music": "N/A"}, clip},
		"left out":              {description, map[string]string{"overall_soundscape": "", "summary": "She walks."}, description},
		"words, not a label":    {description + " The overall soundscape: waves.", nil, description + " The overall soundscape: waves."},
	} {
		if got := Sectioned(c.prompt, c.fields); got != c.want {
			t.Errorf("%s: got %q, want %q", name, got, c.want)
		}
	}
}
