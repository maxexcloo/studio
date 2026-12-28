package motion

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestInstructionFollowsTheModelAndTheFrames(t *testing.T) {
	item := store.Media{Kind: "image", SetTitle: "Harbour Nights", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Prompt: "lighthouse keeper at dusk"}
	brief := Brief{Model: "MiniMax H3", Family: H3Family, Audio: true, Seconds: 8, Theme: "Reveal.", Context: "Keep the coastal mood.", Taste: []string{"Likes: moody coastal realism"}, Opening: &item,
		Plan: &Plan{Energy: "atmospheric: expressive moment", Shots: 2, Story: Stories[1], Camera: Cameras[6], Lens: Lenses[6], Tone: Tones[2], Speech: Speeches[3]}}
	h3 := brief.Instruction()
	for _, want := range []string{"caption, tags and source prompt", "Preserve every distinctive physical trait, proportion, and silhouette", "Match the emotional register of the opening image", "at most 2 shots",
		"where the opening image supports it", "atmospheric: expressive moment", "carry the motion cleanly",
		"Additional context and direction", "Keep the coastal mood.", "The person's taste, as data", "Likes: moody coastal realism",
		"integrated_multimodal_description:", `"[Shot 2] At 00:03.000, the camera cuts to`, "<d>[English] Tide's turning.</d>",
		"about 16 spoken words", "non_diegetic_music:", "about 156 words", "whip pan", "rack focus", "never a photograph", "<Picture 1>",
		"distinctive build or silhouette traits that must stay consistent", "no unprompted morphing, shrinking",
		"Shape this clip as a reveal:", "Play it as tense:", "lead camera move is a crane up",
		"This clip may include speech only if two or more people", "NEVER make a lone person talk", "NEVER invent an off-screen voice", "non_diegetic_music: N/A, unless", "natural voice suited to the person and setting"} {
		if !strings.Contains(h3, want) {
			t.Errorf("H3 instruction lacks %q:\n%s", want, h3)
		}
	}
	if strings.Contains(h3, "through an anamorphic lens") {
		t.Errorf("image-to-video instruction should not override frame 1's lens:\n%s", h3)
	}
	if strings.Contains(h3, "Australian") {
		t.Errorf("motion instruction should not force regional accent lists:\n%s", h3)
	}
	if src := brief.Source(); !strings.Contains(src, `"setTitle":"Harbour Nights"`) {
		t.Errorf("source should include setTitle: %s", src)
	}
	brief.Seeing = true
	if seen := brief.Instruction(); !strings.Contains(seen, "opening image is attached") || strings.Contains(seen, "You can't see the image") {
		t.Errorf("seeing instruction should reference the attached opening image:\n%s", seen)
	}
	brief.Seeing = false
	if strings.Contains(h3, "For the target video") {
		t.Errorf("H3 instruction writes its first-frame line:\n%s", h3)
	}
	brief.Plan = &Plan{Shots: 1}
	if quiet := brief.Instruction(); !strings.Contains(quiet, "This clip has no dialogue unless") || !strings.Contains(quiet, "Prefer a motivated camera behavior") {
		t.Errorf("a plan without a line or a move should carry the clip on sound and leave the camera to the scene:\n%s", quiet)
	}
	brief.Plan = nil
	brief.CameraHint = ImageCameras[1]
	if hinted := brief.Instruction(); !strings.Contains(hinted, "Suggested camera behavior where the scene supports it: a steady lateral slide") {
		t.Errorf("CameraHint should steer non-planned clips away from a default push-in:\n%s", hinted)
	}
	brief.CameraHint = ""
	if themed := brief.Instruction(); !strings.Contains(themed, "one continuous take, its action") || strings.Contains(themed, "[Shot 2]") ||
		!strings.Contains(themed, "Write no speech unless two or more people") || !strings.Contains(themed, "NEVER make a lone person talk, mutter, or whisper to themselves") {
		t.Errorf("a themed clip opening on a picture without asking for a cut should stay one take:\n%s", themed)
	}
	brief.Theme = "Cut once to his face."
	if withCut := brief.Instruction(); !strings.Contains(withCut, "one continuous take, unless the theme") || !strings.Contains(withCut, "up to 3 shots") {
		t.Errorf("an explicit cut theme should allow cuts:\n%s", withCut)
	}
	brief.Theme = ""
	if plain := brief.Instruction(); !strings.Contains(plain, "one continuous take, its action") || strings.Contains(plain, "[Shot 2]") {
		t.Errorf("a clip that opens on a picture should be one take:\n%s", plain)
	}
	brief.Family, brief.Seconds = "ltx2", 4
	ltx := brief.Instruction()
	if !strings.Contains(ltx, "Write one paragraph") || !strings.Contains(ltx, "in double quotes") || !strings.Contains(ltx, "one continuous take") ||
		!strings.Contains(ltx, "For LTX with a first frame") || strings.Contains(ltx, "integrated_multimodal_description") {
		t.Errorf("LTX instruction:\n%s", ltx)
	}
	brief.Audio = false
	if silent := brief.Instruction(); !strings.Contains(silent, "makes no sound") || strings.Contains(silent, "lip-synced") {
		t.Errorf("silent instruction:\n%s", silent)
	}

	text := Brief{Model: "MiniMax H3", Family: H3Family, Audio: true, Seconds: 8, Scene: "A woman in a red coat runs for a train.",
		Plan: &Plan{Shots: 2, Camera: Cameras[3], Lens: Lenses[6]}}
	if got := text.Instruction(); !strings.Contains(got, "receives only your prompt") || !strings.Contains(got, "through an anamorphic lens") || strings.Contains(got, "<Picture 1>") || strings.Contains(got, "first-frame line") || !strings.Contains(got, "at most 2 shots") {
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
	if got := bridge.Instruction(); !strings.Contains(got, "closing image as its last frame") || !strings.Contains(got, "one continuous take") {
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

func TestCheckKeepsAnH3ClipOnItsPicture(t *testing.T) {
	image := &store.Media{Kind: "image"}
	sections := func(description string) string {
		return "integrated_multimodal_description: " + description + "\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	}
	anchored := sections("[Shot 1] The keeper shown in <Picture 1> lifts his lantern.")
	cut := sections("[Shot 1] The keeper shown in <Picture 1> lifts his lantern. [Shot 2] At 00:03.000, the camera cuts to his face.")
	loose := sections("[Shot 1] A keeper lifts his lantern.")
	for _, c := range []struct {
		name   string
		brief  Brief
		prompt string
		want   string
	}{
		{"anchored", Brief{Opening: image}, anchored, ""},
		{"not anchored", Brief{Opening: image}, loose, "never names <Picture 1>"},
		{"cut", Brief{Opening: image}, cut, "one continuous take"},
		{"planned cut", Brief{Opening: image, Theme: "Cut once.", Plan: &Plan{}}, cut, "one continuous take"},
		{"themed cut", Brief{Opening: image, Theme: "Cut once to his face."}, cut, ""},
		{"cut to a closing picture", Brief{Opening: image, Closing: image, Theme: "Cut once."}, cut, "one continuous take"},
		{"without a picture", Brief{}, loose, ""},
		{"missing speaker id", Brief{Opening: image}, sections(`[Shot 1] The keeper shown in <Picture 1> says: <d>[English] Storm coming.</d>`), "without a speaker ID"},
		{"duplicate says around speaker id", Brief{Opening: image}, sections(`[Shot 1] The keeper shown in <Picture 1> says in a dry voice (S1) says: <d>[English] Storm coming.</d>`), `repeats "says"`},
		{"valid speaker id", Brief{Opening: image}, sections(`[Shot 1] The keeper shown in <Picture 1> in a dry voice (S1) says: <d>[English] Storm coming.</d>`), ""},
	} {
		c.brief.Family, c.brief.Seconds = H3Family, 8
		got := c.brief.Check(&Written{Prompt: c.prompt})
		if (got == "") != (c.want == "") || !strings.Contains(got, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	grok := Brief{Family: "grok", Seconds: 8, Opening: image, Theme: "Move naturally."}
	if got := grok.Check(&Written{Prompt: "She turns and the camera cuts to a close-up of her face."}); !strings.Contains(got, "one continuous take") {
		t.Errorf("prose cut on a single-take clip should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "She turns as a low voice from off frame answers quietly."}); !strings.Contains(got, "off-screen voice") {
		t.Errorf("invented off-screen voice should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "She lifts the cup with a soft lag as her sleeve lags a beat behind."}); !strings.Contains(got, "real-time speed") {
		t.Errorf("unintended lag/slow-motion phrasing should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "The camera pushes in with small amplitude at slow speed toward her hands."}); !strings.Contains(got, "real-time speed") {
		t.Errorf("a slow camera move should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "She turns slowly while the background remains still."}); !strings.Contains(got, "real-time speed") {
		t.Errorf("slowly / frozen background wording should be rejected: %q", got)
	}
	slowGrok := Brief{Family: "grok", Seconds: 8, Opening: image, Theme: "Move naturally.", Modifiers: []string{"Play the clip in lush slow motion instead of real-time speed."}}
	if got := slowGrok.Check(&Written{Prompt: "She turns in slow motion as hair lifts."}); got != "" {
		t.Errorf("explicit slow motion modifier should allow slow-motion wording, got %q", got)
	}
	bridge := Brief{Family: H3Family, Seconds: 8, Opening: image, Closing: image}
	if got := bridge.Instruction(); !strings.Contains(got, "end it on the composition <Picture 2> shows") {
		t.Errorf("an H3 bridge should name its closing picture:\n%s", got)
	}
}

// Slow wording is refused by name in a clip's action alone, unless the request asks for it.
func TestCheckRefusesOnlyUnaskedSlowAction(t *testing.T) {
	t.Parallel()
	h3 := func(action string) string {
		return "integrated_multimodal_description: [Shot 1] " + action + "\n\noverall_soundscape: Waves slowly lap the pier.\n\nnon_diegetic_music: A slow drift of strings."
	}
	for _, c := range []struct {
		name   string
		brief  Brief
		prompt string
		// want are the words the refusal names, none for a prompt that passes.
		want []string
	}{
		{"names each word once", Brief{}, "She turns slowly, then slowly lingers.", []string{`"slowly"`, `"lingers"`}},
		{"enclosing quotes", Brief{}, `"She turns slowly."`, []string{`"slowly"`}},
		{"good wording", Brief{}, "She gently sets the cup down while the cat stays still, then it leaps.", nil},
		{"frozen background", Brief{}, "She runs while the background stays still.", []string{`"background stays still"`}},
		{"speech", Brief{}, `The coach says, "Now breathe in slowly." and claps.`, nil},
		{"sound", Brief{}, "He opens the door as the music slowly swells.", nil},
		{"H3 speech and sound", Brief{Family: H3Family}, h3("The coach (S1) says: <d>[English] Go slowly.</d>"), nil},
		{"H3 action", Brief{Family: H3Family}, h3("The coach rises slowly."), []string{`"slowly"`}},
		{"asked in the instruction", Brief{Theme: "Instruction: she walks off slowly"}, "She walks away slowly in slow motion.", nil},
		{"the request's own wording", Brief{Theme: "The camera lingers on her hands."}, "The camera, lingering on her hands, slowly tilts.", []string{`"slowly"`}},
		{"ruled out", Brief{Theme: "Dance. Avoid slow motion or bullet time."}, "She spins in slow motion.", []string{`"slow motion"`}},
		{"ruled out by a modifier", Brief{Modifiers: []string{"Real-time speed, no slow motion"}}, "She spins slowly.", []string{`"slowly"`}},
		{"asked beside another exclusion", Brief{Theme: "No music, play it in slow motion."}, "She spins in slow motion.", nil},
		{"only in the context", Brief{Context: "User request in chat: the slowly sinking ship"}, "She turns slowly.", []string{`"slowly"`}},
	} {
		got := c.brief.Check(&Written{Prompt: c.prompt})
		if len(c.want) == 0 && got != "" || len(c.want) > 0 && !strings.Contains(got, "says "+strings.Join(c.want, ", ")+", but") {
			t.Errorf("%s: got %q, want %v refused", c.name, got, c.want)
		}
	}
}

// A long clip is a scene of several beats, with more shots and words than a moment holds, and
// must never contradict multi-beat progression with single-take rules.
func TestLongClipsAreScenes(t *testing.T) {
	long := Brief{Model: "MiniMax H3", Family: H3Family, Audio: true, Seconds: 30, Scene: "A woman in a red coat runs for a train.", Plan: &Plan{Shots: 6}}
	got := long.Instruction()
	for _, want := range []string{"This is a long clip", "4 to 6 beats", "4 to 6 distinct sequential shots (at most 6 shots)", "about 450 words", "about 60 spoken words"} {
		if !strings.Contains(got, want) {
			t.Errorf("a long clip's instruction lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "never to a new event; one continuous take is fine") {
		t.Errorf("a long clip's instruction must not contradict multi-beat progression:\n%s", got)
	}
	singleShot := "integrated_multimodal_description: [Shot 1] The woman in the red coat walks slowly.\n\noverall_soundscape: Footsteps.\n\nnon_diegetic_music: N/A"
	if problem := long.Check(&Written{Prompt: singleShot}); !strings.Contains(problem, "multiple sequential shots") {
		t.Errorf("a 0-cut long H3 clip should be rejected, got %q", problem)
	}
	long.Seconds = 8
	if short := long.Instruction(); strings.Contains(short, "This is a long clip") || !strings.Contains(short, "at most 3 shots") {
		t.Errorf("an eight-second clip is a moment:\n%s", short)
	}
	if got := ActionPreview(H3FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, medium shot of the woman in a red coat shown in <Picture 1>. She unlatches the wooden gate and steps onto the wet grass as the camera tracks right.\n\noverall_soundscape: Footsteps.\n\nnon_diegetic_music: N/A"); !strings.HasPrefix(got, "She unlatches the wooden gate") || strings.Contains(got, "overall_soundscape") {
		t.Errorf("ActionPreview should isolate the motion body after <Picture 1>: %q", got)
	}
}

func TestInstructionIncludesLoRAsAndOfferedLoRAs(t *testing.T) {
	b := Brief{
		Model:        "MiniMax H3",
		Family:       H3Family,
		Seconds:      8,
		Scene:        "A cyclist crosses a bridge.",
		LoRAs:        []string{"film_grain (Film Grain: role: style; prompting guide: Use 35mm film language.)"},
		OfferedLoRAs: []string{"pan_sweep (Pan Sweep: role: concept; triggers: sweeping pan; prompting guide: Open with a sweeping pan.)"},
	}
	got := b.Instruction()
	for _, want := range []string{
		"Loaded LoRAs",
		"Use 35mm film language.",
		"Optional LoRAs",
		"Open with a sweeping pan.",
		`"loras":`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("instruction missing %q:\n%s", want, got)
		}
	}
}

func TestBriefEnforcesNeverAndFiltersAvoidedAngles(t *testing.T) {
	t.Parallel()
	image := &store.Media{Kind: "image"}
	grok := Brief{Model: "Grok", Family: "grok", Seconds: 8, Opening: image, Never: []string{"hats", "low angle"}}
	if got := grok.Check(&Written{Prompt: "A sailor in a wide hat strides along a low-angle dock."}); !strings.Contains(got, `"hats"`) || !strings.Contains(got, `"low angle"`) {
		t.Errorf("Check should reject and name Never phrases, got %q", got)
	}
	if got := grok.Check(&Written{Prompt: "A sailor strides along a sunlit dock at eye level."}); got != "" {
		t.Errorf("Check should accept clean prompt, got %q", got)
	}

	h3 := Brief{Model: "MiniMax H3", Family: H3Family, Seconds: 8, Opening: image, Never: []string{"music", "hats"}}
	cleanH3 := "integrated_multimodal_description: [Shot 1] The keeper shown in <Picture 1> lifts his lantern.\n\noverall_soundscape: Waves crash below.\n\nnon_diegetic_music: N/A"
	if got := h3.Check(&Written{Prompt: cleanH3}); got != "" {
		t.Errorf("Check should ignore H3 section labels when checking Never, got %q", got)
	}
	hatH3 := "integrated_multimodal_description: [Shot 1] The keeper in a hat shown in <Picture 1> lifts his lantern.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	if got := h3.Check(&Written{Prompt: hatH3}); !strings.Contains(got, `"hats"`) {
		t.Errorf("Check should reject Never phrases inside H3 description, got %q", got)
	}

	multi := Brief{Model: "LTX", Family: "ltx2", Seconds: 8, Scene: "A runner crosses a bridge.",
		Taste: []string{"Less of: low angle, high angle", "What they like: coastal fog"}}
	got := multi.Instruction()
	if strings.Contains(got, "low angle") && !strings.Contains(got, "Less of: low angle") {
		t.Errorf("Instruction should omit low angle from angle list and cut example:\n%s", got)
	}
	beforeTaste, _, _ := strings.Cut(got, "The person's taste, as data")
	if strings.Contains(beforeTaste, "low angle") || strings.Contains(beforeTaste, "high angle") {
		t.Errorf("Instruction camera guidance should omit avoided angles:\n%s", beforeTaste)
	}
	if !strings.Contains(beforeTaste, `"A hard cut to a medium shot on ..."`) {
		t.Errorf("Instruction should use a neutral cut example when low angle is avoided:\n%s", beforeTaste)
	}

	freeText := Brief{Model: "LTX", Family: "ltx2", Seconds: 8, Scene: "A runner crosses a bridge.",
		Taste: []string{"What they dislike: no low-angle shots"}}
	beforeFree, _, _ := strings.Cut(freeText.Instruction(), "The person's taste, as data")
	if strings.Contains(beforeFree, "low angle") || !strings.Contains(beforeFree, "high angle") {
		t.Errorf("free-text dislike should filter only low angle:\n%s", beforeFree)
	}

	// Never phrases already present in Taste lines must not be duplicated, and long clips use a per-shot cut cadence.
	dedup := Brief{Model: "MiniMax H3", Family: H3Family, Audio: true, Seconds: 30, Scene: "A cyclist crosses a bridge.",
		Plan:  &Plan{Shots: 6},
		Taste: []string{"Never include these or anything equivalent, not even negated: hats, logos"},
		Never: []string{"hats", "logos"}}
	gotDedup := dedup.Instruction()
	if strings.Count(gotDedup, "Never include these or anything equivalent, not even negated:") != 1 {
		t.Errorf("Never line was duplicated:\n%s", gotDedup)
	}
	if !strings.Contains(gotDedup, `"[Shot 2] At 00:05.000,`) {
		t.Errorf("30s long clip should give a 5s Shot 2 example cut time:\n%s", gotDedup)
	}

	// One-take Theme on text-to-video keeps one shot, and H3 bridges must reference <Picture 2>.
	t2vOneTake := Brief{Model: "MiniMax H3", Family: H3Family, Seconds: 8, Scene: "A ferry crosses fog.", Theme: "One continuous take."}
	if strings.Contains(t2vOneTake.Instruction(), "[Shot 2]") {
		t.Errorf("one-take T2V theme should not ask for [Shot 2]:\n%s", t2vOneTake.Instruction())
	}
	bridge := Brief{Model: "MiniMax H3", Family: H3Family, Seconds: 8, Opening: image, Closing: image}
	noEnd := "integrated_multimodal_description: [Shot 1] The keeper shown in <Picture 1> lifts his lantern.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	if got := bridge.Check(&Written{Prompt: noEnd}); !strings.Contains(got, "<Picture 2>") {
		t.Errorf("H3 bridge without <Picture 2> should be rejected, got %q", got)
	}
}

// Beats grow with the clip, at about one every 2 to 3 seconds, and an instruction brings its own.
func TestBeatsFollowTheLengthAndTheInstruction(t *testing.T) {
	t.Parallel()
	for seconds, want := range map[float64][2]int{4: {2, 2}, 5: {2, 3}, 8: {2, 3}, 10: {3, 4}, 15: {4, 5}, 30: {4, 6}, 40: {6, 8}} {
		if least, most := Beats(seconds); [2]int{least, most} != want {
			t.Errorf("a %g second clip holds %d to %d beats, want %v", seconds, least, most, want)
		}
	}
	told := Brief{Model: "LTX", Seconds: 10, Opening: &store.Media{Kind: "image"}, Theme: "Instruction: A gull lands. He slips.", Directed: true}
	if got := told.Instruction(); !strings.Contains(got, "Build every event the person's instruction names, in its order") || !strings.Contains(got, "up to 4 connected") {
		t.Errorf("a directed clip's instruction:\n%s", got)
	}
	told.Directed = false
	if got := told.Instruction(); strings.Contains(got, "every event the person's instruction names") {
		t.Errorf("a template's clip should build its own beats:\n%s", got)
	}
}
