package motion

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestInstructionFollowsTheModelAndTheFrames(t *testing.T) {
	item := store.Media{Kind: "image", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Prompt: "lighthouse keeper at dusk"}
	brief := Brief{Model: "MiniMax H3", Family: H3Family, Audio: true, Seconds: 8, Theme: "Reveal.", Opening: &item,
		Plan: &Plan{Energy: "high action", Shots: 3, Camera: "handheld", Event: "an exchange with someone", Tone: "tense"}}
	h3 := brief.Instruction()
	for _, want := range []string{"caption, tags and source prompt", "a small scene with intent", "plan it as 3 shots",
		"where the opening image supports it", "choose the nearest event it does hold", "visibly different in the last frame", "never mid-motion",
		"integrated_multimodal_description:", `"[Shot 2] At 00:03.000, the camera cuts to`, "<d>[English] Tide's turning.</d>",
		"about 16 spoken words", "non_diegetic_music:", "about 250 words", "whip pan", "rack focus", "never a photograph", "<Picture 1>"} {
		if !strings.Contains(h3, want) {
			t.Errorf("H3 instruction lacks %q:\n%s", want, h3)
		}
	}
	if strings.Contains(h3, "continuous shot") || strings.Contains(h3, "For the target video") {
		t.Errorf("H3 instruction asks for one shot or its first-frame line:\n%s", h3)
	}
	brief.Plan = nil
	if unplanned := brief.Instruction(); !strings.Contains(unplanned, "up to 3 shots") || !strings.Contains(unplanned, "at least two unless") {
		t.Errorf("a clip without a plan should choose its shots:\n%s", unplanned)
	}
	brief.Family, brief.Seconds = "ltx2", 4
	ltx := brief.Instruction()
	if !strings.Contains(ltx, "Write one paragraph") || !strings.Contains(ltx, "in double quotes") || !strings.Contains(ltx, "one shot carried by") ||
		strings.Contains(ltx, "integrated_multimodal_description") {
		t.Errorf("LTX instruction:\n%s", ltx)
	}
	brief.Audio = false
	if silent := brief.Instruction(); !strings.Contains(silent, "makes no sound") || strings.Contains(silent, "lip-synced") {
		t.Errorf("silent instruction:\n%s", silent)
	}

	text := Brief{Model: "MiniMax H3", Family: H3Family, Audio: true, Seconds: 8, Scene: "A woman in a red coat runs for a train."}
	if got := text.Instruction(); !strings.Contains(got, "receives only your prompt") || strings.Contains(got, "<Picture 1>") || strings.Contains(got, "first-frame line") {
		t.Errorf("text-to-video instruction:\n%s", got)
	}
	if got := text.Source(); !strings.Contains(got, `"openingScene":"A woman in a red coat runs for a train."`) {
		t.Errorf("text-to-video source: %s", got)
	}
	if got := text.Finish("integrated_multimodal_description: [Shot 1] ..."); strings.HasPrefix(got, H3FirstFrame) {
		t.Errorf("a clip without an opening picture takes no first-frame line:\n%s", got)
	}

	end := store.Media{Kind: "image", Caption: "The same keeper at night, the lamp lit."}
	bridge := Brief{Model: "Keyframes", Seconds: 8, Opening: &item, Closing: &end}
	if got := bridge.Instruction(); !strings.Contains(got, "closing image as its last frame") || !strings.Contains(got, "one shot carried by") {
		t.Errorf("bridge instruction:\n%s", got)
	}
	if got := bridge.Source(); !strings.Contains(got, `"closing":{"caption":"The same keeper at night, the lamp lit."`) {
		t.Errorf("bridge source: %s", got)
	}
}

func TestFinishLeadsH3WithOneFirstFrameLine(t *testing.T) {
	b := Brief{Family: H3Family, Opening: &store.Media{Kind: "image"}}
	written := b.Finish(`"integrated_multimodal_description: [Shot 1] ..."`)
	if !strings.HasPrefix(written, H3FirstFrame+"\n\nintegrated_multimodal_description") || b.Finish(written) != written {
		t.Errorf("H3 prompt lacks one first-frame line:\n%s", written)
	}
}

func TestDescriptiveDropsTheFormat(t *testing.T) {
	prompt := H3FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, a fisherman mends a net. [Shot 2] At 00:03.000, the old fisherman (S1) says: <d>[English] Tide's turning.</d>\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	got := strings.Join(strings.Fields(Descriptive(prompt)), " ")
	if want := "Live-action, a fisherman mends a net. the old fisherman says: Tide's turning. Gulls. N/A"; got != want {
		t.Errorf("Descriptive = %q, want %q", got, want)
	}
}
