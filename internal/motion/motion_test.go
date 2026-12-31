package motion

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// sectioned is a model that takes its prompts in sections and may cut.
var sectioned = models.Prompting{Format: h3.Sections, Cuts: true}

func TestInstructionFollowsTheModelAndTheFrames(t *testing.T) {
	item := items.Media{Kind: "image", SetTitle: "Harbour Nights", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Prompt: "lighthouse keeper at dusk"}
	brief := Brief{Model: "MiniMax H3", Prompting: sectioned, Audio: true, Seconds: 8, Theme: "Reveal.", Context: "Keep the coastal mood.", Taste: []string{"Likes: moody coastal realism"}, Opening: &item,
		Fresh: true, Concept: "He steps down to a boat he did not expect; the camera cranes up after him"}
	form := brief.Instruction()
	for _, want := range []string{"caption, tags and source prompt", "name any distinctive build once", "Match the opening image's mood", "It may cut once",
		"as data; make it what happens", "the camera cranes up after him", "the events of the idea chosen below, in its order and none left out", "up to 3 connected physical beats where it names only one", `"left_out": [`,
		"Additional context and direction", "Keep the coastal mood.", "The person's taste, as data", "Likes: moody coastal realism",
		"integrated_multimodal_description:", `"[Shot 2] At 00:03.000, the camera cuts to`, "(S1) says: <d>[{language}] {their words}.</d>",
		"about 16 spoken words", "non_diegetic_music:", "about 156 words", "whip pan", "rack focus", "never a photograph", "<Picture 1>",
		"distinctive build or silhouette traits that must stay consistent", "no morphing",
		"names a camera move, use it", "The idea decides who speaks", "a person on their own included", "Say the words the idea gives", "Never add a voice from out of frame", "non_diegetic_music: N/A, unless", "natural voice suited to the person and setting"} {
		if !strings.Contains(form, want) {
			t.Errorf("H3 instruction lacks %q:\n%s", want, form)
		}
	}
	if strings.Contains(form, "Australian") {
		t.Errorf("motion instruction should not force regional accent lists:\n%s", form)
	}
	if src := brief.Source(); !strings.Contains(src, `"setTitle":"Harbour Nights"`) {
		t.Errorf("source should include setTitle: %s", src)
	}
	// A repaired picture names the fault it no longer has, which a clip mustn't bring back.
	item.Origin, item.OriginDetail = provenance.OriginComposer, provenance.FixDetail("six fingers")
	if src := brief.Source(); strings.Contains(src, "six fingers") {
		t.Errorf("source should leave out a repaired fault: %s", src)
	}
	brief.Seeing = true
	if seen := brief.Instruction(); !strings.Contains(seen, "opening image is attached") || strings.Contains(seen, "You can't see the image") {
		t.Errorf("seeing instruction should reference the attached opening image:\n%s", seen)
	}
	brief.Seeing = false
	if strings.Contains(form, "For the target video") {
		t.Errorf("H3 instruction writes its first-frame line:\n%s", form)
	}
	brief.Concept, brief.Fresh = "", false
	if themed := brief.Instruction(); !strings.Contains(themed, "one continuous take.") || strings.Contains(themed, "[Shot 2]") ||
		!strings.Contains(themed, Speaking) {
		t.Errorf("a themed clip opening on a picture without asking for a cut should stay one take:\n%s", themed)
	}
	brief.Theme = "Cut once to his face."
	if withCut := brief.Instruction(); !strings.Contains(withCut, "up to 3 shots") {
		t.Errorf("an explicit cut theme should allow cuts:\n%s", withCut)
	}
	brief.Theme = ""
	if plain := brief.Instruction(); !strings.Contains(plain, "one continuous take.") || strings.Contains(plain, "[Shot 2]") {
		t.Errorf("a clip that opens on a picture should be one take:\n%s", plain)
	}
	brief.Prompting, brief.Seconds = models.Prompting{}, 4
	ltx := brief.Instruction()
	if !strings.Contains(ltx, "Write one paragraph") || !strings.Contains(ltx, "in double quotes") || !strings.Contains(ltx, "one continuous take") ||
		!strings.Contains(ltx, "not what the opening image already shows") || strings.Contains(ltx, "integrated_multimodal_description") {
		t.Errorf("LTX instruction:\n%s", ltx)
	}
	brief.Audio = false
	if silent := brief.Instruction(); !strings.Contains(silent, "makes no sound") || strings.Contains(silent, "lip-synced") {
		t.Errorf("silent instruction:\n%s", silent)
	}

	text := Brief{Model: "MiniMax H3", Prompting: sectioned, Audio: true, Seconds: 8, Scene: "A woman in a red coat runs for a train.",
		Fresh: true}
	if got := text.Instruction(); !strings.Contains(got, "receives only your prompt") || strings.Contains(got, "<Picture 1>") || strings.Contains(got, "first-frame line") || !strings.Contains(got, "may cut once") {
		t.Errorf("text-to-video instruction:\n%s", got)
	}
	if got := text.Source(); !strings.Contains(got, `"openingScene":"A woman in a red coat runs for a train."`) {
		t.Errorf("text-to-video source: %s", got)
	}
	if got := text.Finish("integrated_multimodal_description: [Shot 1] ..."); strings.HasPrefix(got, h3.FirstFrame) {
		t.Errorf("a clip without an opening picture takes no first-frame line:\n%s", got)
	}

	end := items.Media{Kind: "image", Caption: "The same keeper at night, the lamp lit."}
	bridge := Brief{Model: "Keyframes", Seconds: 8, Opening: &item, Closing: &end}
	if got := bridge.Instruction(); !strings.Contains(got, "closing image as its last frame") || !strings.Contains(got, "one continuous take") {
		t.Errorf("bridge instruction:\n%s", got)
	}
	if got := bridge.Source(); !strings.Contains(got, `"closing":{"caption":"The same keeper at night, the lamp lit."`) {
		t.Errorf("bridge source: %s", got)
	}
}

func TestFinishLeadsH3WithOneFirstFrameLine(t *testing.T) {
	b := Brief{Prompting: sectioned, Opening: &items.Media{Kind: "image"}}
	written := b.Finish(`"integrated_multimodal_description: [Shot 1] ..."`)
	if !strings.HasPrefix(written, h3.FirstFrame+"\n\nintegrated_multimodal_description") || b.Finish(written) != written {
		t.Errorf("H3 prompt lacks one first-frame line:\n%s", written)
	}
}

func TestCheckKeepsAnH3ClipOnItsPicture(t *testing.T) {
	image := &items.Media{Kind: "image"}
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
		{"allowed cut", Brief{Opening: image, Fresh: true, Seconds: 8}, cut, ""},
		{"two cuts", Brief{Opening: image, Fresh: true, Seconds: 8}, sections("[Shot 1] The keeper shown in <Picture 1> turns. [Shot 2] At 00:03.000, his face. [Shot 3] At 00:06.000, the sea."), "only once"},
		{"themed cut", Brief{Opening: image, Theme: "Cut once to his face."}, cut, ""},
		{"cut to a closing picture", Brief{Opening: image, Closing: image, Theme: "Cut once."}, strings.Replace(cut, "his face", "<Picture 2>", 1), "one continuous take"},
		{"without a picture", Brief{}, loose, ""},
		{"missing speaker id", Brief{Opening: image}, sections(`[Shot 1] The keeper shown in <Picture 1> says: <d>[English] Storm coming.</d> The mate says: <d>[English] Aye.</d>`), "without a speaker ID"},
		{"duplicate says around speaker id", Brief{Opening: image}, sections(`[Shot 1] The keeper shown in <Picture 1> says in a dry voice (S1) says: <d>[English] Storm coming.</d>`), `repeats "says"`},
		{"valid speaker id", Brief{Opening: image}, sections(`[Shot 1] The keeper shown in <Picture 1> in a dry voice (S1) says: <d>[English] Storm coming.</d>`), ""},
	} {
		c.brief.Prompting, c.brief.Seconds = sectioned, 8
		got := c.brief.Check(&Written{Prompt: c.prompt})
		if (got == "") != (c.want == "") || !strings.Contains(got, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	grok := Brief{Seconds: 8, Opening: image, Theme: "Move naturally."}
	if got := grok.Check(&Written{Prompt: "She turns and the camera cuts to a close-up of her face."}); !strings.Contains(got, "one continuous take") {
		t.Errorf("prose cut on a single-take clip should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "She turns as a low voice from off frame answers quietly."}); !strings.Contains(got, "off-screen voice") {
		t.Errorf("invented off-screen voice should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "She turns slowly while the background remains still."}); got != "" {
		t.Errorf("a clip nothing asks to be fast may be as quiet as its picture: %q", got)
	}
	grok.Theme = "A fast, energetic dance."
	if got := grok.Check(&Written{Prompt: "She lifts the cup with a soft lag as her sleeve lags a beat behind."}); !strings.Contains(got, "real-time speed") {
		t.Errorf("unintended lag/slow-motion phrasing should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "The camera pushes in with small amplitude at slow speed toward her hands."}); !strings.Contains(got, "real-time speed") {
		t.Errorf("a slow camera move should be rejected: %q", got)
	}
	if got := grok.Check(&Written{Prompt: "She turns slowly while the background remains still."}); !strings.Contains(got, "real-time speed") {
		t.Errorf("slowly / frozen background wording should be rejected: %q", got)
	}
	slowGrok := Brief{Seconds: 8, Opening: image, Theme: "Move naturally.", Modifiers: []string{"Play the clip in lush slow motion instead of real-time speed."}}
	if got := slowGrok.Check(&Written{Prompt: "She turns in slow motion as hair lifts."}); got != "" {
		t.Errorf("explicit slow motion modifier should allow slow-motion wording, got %q", got)
	}
	bridge := Brief{Prompting: sectioned, Seconds: 8, Opening: image, Closing: image}
	if got := bridge.Instruction(); !strings.Contains(got, "end it on the composition <Picture 2> shows") {
		t.Errorf("an H3 bridge should name its closing picture:\n%s", got)
	}
}

// Slow wording is refused by name in the action of a clip asked to run fast, or without slow motion,
// alone, and never where the request asks for it.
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
		{"H3 speech and sound", Brief{Prompting: sectioned}, h3("The coach (S1) says: <d>[English] Go slowly.</d>"), nil},
		{"H3 action", Brief{Prompting: sectioned}, h3("The coach rises slowly."), []string{`"slowly"`}},
		{"asked in the instruction", Brief{Theme: "Instruction: she walks off slowly"}, "She walks away slowly in slow motion.", nil},
		{"the request's own wording", Brief{Theme: "The camera lingers on her hands."}, "The camera, lingering on her hands, slowly tilts.", []string{`"slowly"`}},
		{"ruled out", Brief{Theme: "Dance. Avoid slow motion or bullet time."}, "She spins in slow motion.", []string{`"slow motion"`}},
		{"ruled out by a modifier", Brief{Modifiers: []string{"Real-time speed, no slow motion"}}, "She spins slowly.", []string{`"slowly"`}},
		{"asked beside another exclusion", Brief{Theme: "No music, play it in slow motion."}, "She spins in slow motion.", nil},
		{"ruled out after", Brief{Theme: "She dances. Slow motion is not wanted."}, "She spins slowly.", []string{`"slowly"`}},
		{"ruled out in a list", Brief{Theme: "She dances with no cuts, music or slow motion."}, "She spins slowly.", []string{`"slowly"`}},
		{"ruled out in a longer list", Brief{Theme: "Avoid cuts, text, or any slow motion."}, "She spins slowly.", []string{`"slowly"`}},
		{"a refusal in another sentence", Brief{Theme: "No music. Fast, sharp or slow motion."}, "She spins slowly.", nil},
		{"one slow thing asked for", Brief{Theme: "A slow push in on her hands."}, "The camera slowly pushes in as she ties the knot.", nil},
		{"asked by a modifier", Brief{Modifiers: []string{"Play it in slow motion."}}, "She spins slowly.", nil},
		{"single-quoted speech", Brief{}, "The coach says, 'Don't rush, go slowly.' and claps.", nil},
		{"an apostrophe isn't speech", Brief{}, "The dogs' owner turns slowly to the cats' bowl.", []string{`"slowly"`}},
		{"sound after the word", Brief{}, "She leaps the gate over slowly building music.", nil},
		{"action beside sound", Brief{}, "She turns slowly as the music swells.", []string{`"slowly"`}},
		{"what hangs in the air", Brief{}, "He slams the door and the dust lingers in the light.", nil},
		{"a creeping plant", Brief{}, "She tears the creeping vine off the wall.", nil},
		{"only in the context", Brief{Context: "User request in chat: the slowly sinking ship"}, "She turns slowly.", []string{`"slowly"`}},
	} {
		c.brief.Modifiers = append(c.brief.Modifiers, "Fast and full of energy.")
		got := c.brief.Check(&Written{Prompt: c.prompt})
		if len(c.want) == 0 && got != "" || len(c.want) > 0 && !strings.Contains(got, "says "+strings.Join(c.want, ", ")+", but") {
			t.Errorf("%s: got %q, want %v refused", c.name, got, c.want)
		}
	}
}

// A long clip is a scene of several beats, with more shots and words than a moment holds, and
// must never contradict multi-beat progression with single-take rules.
func TestLongClipsAreScenes(t *testing.T) {
	long := Brief{Model: "MiniMax H3", Prompting: sectioned, Audio: true, Seconds: 30, Scene: "A woman in a red coat runs for a train.", Fresh: true}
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
	if short := long.Instruction(); strings.Contains(short, "This is a long clip") || !strings.Contains(short, "may cut once") {
		t.Errorf("an eight-second clip is a moment:\n%s", short)
	}
	if got := ActionPreview(h3.FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, medium shot of the woman in a red coat shown in <Picture 1>. She unlatches the wooden gate and steps onto the wet grass as the camera tracks right.\n\noverall_soundscape: Footsteps.\n\nnon_diegetic_music: N/A"); !strings.HasPrefix(got, "She unlatches the wooden gate") || strings.Contains(got, "overall_soundscape") {
		t.Errorf("ActionPreview should isolate the motion body after <Picture 1>: %q", got)
	}
}

func TestInstructionIncludesLoRAsAndOfferedLoRAs(t *testing.T) {
	b := Brief{
		Model:        "MiniMax H3",
		Prompting:    sectioned,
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
	image := &items.Media{Kind: "image"}
	grok := Brief{Model: "Grok", Seconds: 8, Opening: image, Never: []string{"hats", "low angle"}}
	if got := grok.Check(&Written{Prompt: "A sailor in a wide hat strides along a low-angle dock."}); !strings.Contains(got, `"hats"`) || !strings.Contains(got, `"low angle"`) {
		t.Errorf("Check should reject and name Never phrases, got %q", got)
	}
	if got := grok.Check(&Written{Prompt: "A sailor strides along a sunlit dock at eye level."}); got != "" {
		t.Errorf("Check should accept clean prompt, got %q", got)
	}

	h3 := Brief{Model: "MiniMax H3", Prompting: sectioned, Seconds: 8, Opening: image, Never: []string{"music", "hats"}}
	cleanH3 := "integrated_multimodal_description: [Shot 1] The keeper shown in <Picture 1> lifts his lantern.\n\noverall_soundscape: Waves crash below.\n\nnon_diegetic_music: N/A"
	if got := h3.Check(&Written{Prompt: cleanH3}); got != "" {
		t.Errorf("Check should ignore H3 section labels when checking Never, got %q", got)
	}
	hatH3 := "integrated_multimodal_description: [Shot 1] The keeper in a hat shown in <Picture 1> lifts his lantern.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	if got := h3.Check(&Written{Prompt: hatH3}); !strings.Contains(got, `"hats"`) {
		t.Errorf("Check should reject Never phrases inside H3 description, got %q", got)
	}

	multi := Brief{Model: "LTX", Seconds: 8, Scene: "A runner crosses a bridge.",
		Avoided: []string{"low angle", "high angle"}, Taste: []string{"Less of: low angle, high angle", "What they like: coastal fog"}}
	got := multi.Instruction()
	if strings.Contains(got, "low angle") && !strings.Contains(got, "Less of: low angle") {
		t.Errorf("Instruction should omit low angle from angle list and cut example:\n%s", got)
	}
	beforeTaste, _, _ := strings.Cut(got, "The person's taste, as data")
	if strings.Contains(beforeTaste, "low angle") || strings.Contains(beforeTaste, "high angle") {
		t.Errorf("Instruction camera guidance should omit avoided angles:\n%s", beforeTaste)
	}

	freeText := Brief{Model: "LTX", Seconds: 8, Scene: "A runner crosses a bridge.",
		Avoided: []string{"no low-angle shots"}, Taste: []string{"What they dislike: no low-angle shots"}}
	beforeFree, _, _ := strings.Cut(freeText.Instruction(), "The person's taste, as data")
	if strings.Contains(beforeFree, "low angle") || !strings.Contains(beforeFree, "high angle") {
		t.Errorf("free-text dislike should filter only low angle:\n%s", beforeFree)
	}

	// Never phrases already present in Taste lines must not be duplicated, and long clips use a per-shot cut cadence.
	dedup := Brief{Model: "MiniMax H3", Prompting: sectioned, Audio: true, Seconds: 30, Scene: "A cyclist crosses a bridge.",
		Fresh: true,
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
	t2vOneTake := Brief{Model: "MiniMax H3", Prompting: sectioned, Seconds: 8, Scene: "A ferry crosses fog.", Theme: "One continuous take."}
	if strings.Contains(t2vOneTake.Instruction(), "[Shot 2]") {
		t.Errorf("one-take T2V theme should not ask for [Shot 2]:\n%s", t2vOneTake.Instruction())
	}
	bridge := Brief{Model: "MiniMax H3", Prompting: sectioned, Seconds: 8, Opening: image, Closing: image}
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
	told := Brief{Model: "LTX", Seconds: 10, Opening: &items.Media{Kind: "image"}, Theme: "Instruction: A gull lands. He slips.", Directed: true}
	if got := told.Instruction(); !strings.Contains(got, "Build every event the person's instruction names, in its order") || !strings.Contains(got, "up to 4 connected") {
		t.Errorf("a directed clip's instruction:\n%s", got)
	}
	told.Directed = false
	if got := told.Instruction(); strings.Contains(got, "every event the person's instruction names") {
		t.Errorf("a template's clip should build its own beats:\n%s", got)
	}
}

func opens(kind string) *items.Media { return &items.Media{Kind: kind} }

// Words settle what they name, and the rest is left to the clip's idea.
func TestNamedFindsWhatTheWordsDecide(t *testing.T) {
	t.Parallel()
	for words, want := range map[string]Parts{
		"":                                       {},
		"She climbs the ladder.":                 {Events: true},
		"Slow push in on her face":               {Camera: true},
		"The camera whip pans to the door.":      {Camera: true},
		"He says hello as the camera pulls back": {Events: true, Camera: true, Speech: true},
		"She cuts the cake.":                     {Events: true},
		"Quick cuts, no talking":                 {Speech: true, Silent: true},
		"Nobody talks to themselves.":            {Speech: true},
	} {
		if got := Named(words); got != want {
			t.Errorf("Named(%q) = %+v, want %+v", words, got, want)
		}
	}
}

// A clip is told its idea where one was chosen, and what a LoRA or its chat leads; without any it is
// told no story, mood or move.
func TestInstructionTellsWhatLeadsTheClip(t *testing.T) {
	t.Parallel()
	const idea = "A gull lands on the rail and he backs away; the camera slides with him"
	for name, c := range map[string]struct {
		brief       Brief
		has, hasNot []string
	}{
		"idea": {Brief{Concept: idea}, []string{idea, "names a camera move, use it"}, nil},
		"LoRA": {Brief{LoRAs: []string{"sway (Sway)"}, LeadLoRAs: []string{"sway"}, Strengths: "swaying cloth", Approach: "Start over."},
			[]string{"This is made to show what sway can do", "does best, as data: swaying cloth", "Start over."}, []string{"the idea chosen"}},
		"chat":              {Brief{Context: "They said the storm breaks next.", ChatLed: true}, []string{"leads this clip"}, nil},
		"theme before chat": {Brief{Context: "They said the storm breaks next.", ChatLed: true, Decided: Parts{Events: true}}, nil, []string{"leads this clip"}},
		"picture's own mood": {Brief{Audio: true, Seconds: 8, Theme: "Follow the picture.", Guides: []string{"Name the lens."}, Recent: []string{"A kite snaps its string."},
			Decided: Parts{Events: true, Camera: true, Speech: true, Mood: true}},
			[]string{"as calm or as wild as it is", "Name the lens.", "A kite snaps its string.", "real-time 1x speed"},
			[]string{"brisk and decisive", "the idea chosen", "play it as", "Lean toward this energy", "lead camera move is"}},
	} {
		c.brief.Model, c.brief.Opening = "M", opens("image")
		told := c.brief.Instruction()
		for _, want := range c.has {
			if !strings.Contains(told, want) {
				t.Errorf("%s: the writer isn't told %q", name, want)
			}
		}
		for _, no := range c.hasNot {
			if strings.Contains(told, no) {
				t.Errorf("%s: the writer is told %q", name, no)
			}
		}
	}
}

// A new clip may cut where its model holds people across one, and one rewritten stays as it is.
func TestShotsFollowTheModelLengthAndRequest(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		brief Brief
		want  int
	}{
		"picture":          {Brief{Fresh: true, Seconds: 10, Opening: opens("image")}, 1},
		"H3 short":         {Brief{Fresh: true, Prompting: sectioned, Seconds: 5, Opening: opens("image")}, 1},
		"H3":               {Brief{Fresh: true, Prompting: sectioned, Seconds: 8, Opening: opens("image")}, 2},
		"H3 long":          {Brief{Fresh: true, Prompting: sectioned, Seconds: 30, Opening: opens("image")}, 6},
		"H3 rewritten":     {Brief{Prompting: sectioned, Seconds: 8, Opening: opens("image")}, 1},
		"H3 to a closing":  {Brief{Fresh: true, Prompting: sectioned, Seconds: 8, Opening: opens("image"), Closing: opens("image")}, 1},
		"H3 as one take":   {Brief{Fresh: true, Prompting: sectioned, Seconds: 8, Opening: opens("image"), Theme: "One continuous take."}, 1},
		"words, short":     {Brief{Fresh: true, Seconds: 5}, 1},
		"words":            {Brief{Fresh: true, Seconds: 10}, 2},
		"words, long":      {Brief{Fresh: true, Seconds: 30}, 6},
		"picture, asked":   {Brief{Fresh: true, Seconds: 10, Opening: opens("image"), Theme: "Quick cuts."}, 4},
		"words, rewritten": {Brief{Seconds: 10}, 4},
	} {
		if got := c.brief.shots(); got != c.want {
			t.Errorf("%s: %d shots, want %d", name, got, c.want)
		}
	}
}

// Speech, facing the viewer and the impossible give way only where the request asks for them.
func TestRulesGiveWayOnlyWhereAsked(t *testing.T) {
	t.Parallel()
	const alone, facing, impossible = "a person on their own included", "not addressed to the camera", "Let nothing impossible happen"
	for name, c := range map[string]struct {
		brief  Brief
		has    []string
		hasNot []string
	}{
		"plain":     {Brief{}, []string{alone, facing, impossible}, nil},
		"vlog":      {Brief{Theme: "She talks to the viewer and shows them round."}, []string{impossible, "speaks to the viewer"}, []string{alone, facing}},
		"ruled out": {Brief{Theme: "She never looks to the camera."}, []string{alone, facing}, nil},
		"silent":    {Brief{Theme: "She works in silence.", Decided: Parts{Speech: true, Silent: true}}, []string{"Nobody speaks"}, []string{alone}},
		"an idea":   {Brief{Concept: "She curses the gull."}, []string{"The idea decides who speaks", alone, "where it has nobody speak, nobody does"}, []string{Speaking}},
		"alive":     {Brief{Theme: "Things in the scene start moving with a mind of their own."}, []string{alone}, []string{impossible}},
		"talk":      {Brief{Theme: "They argue.", Talk: true}, []string{"A person on their own speaks too", "only where the theme needs two"}, []string{Speaking}},
	} {
		c.brief.Audio, c.brief.Opening = true, opens("image")
		got := c.brief.Instruction()
		for _, want := range c.has {
			if !strings.Contains(got, want) {
				t.Errorf("%s lacks %q:\n%s", name, want, got)
			}
		}
		for _, not := range c.hasNot {
			if strings.Contains(got, not) {
				t.Errorf("%s has %q:\n%s", name, not, got)
			}
		}
	}
}

// A model's guide sets the prompt's length and shape alone; without one Studio's own words do.
func TestTheGuideSetsLengthAndForm(t *testing.T) {
	t.Parallel()
	guide := "How to prompt it.\n\nRules:\n- With a first frame, never re-describe it.\n- For edits, state the change.\n\nImage rules:\n- Name the lens."
	for family, prompting := range map[string]models.Prompting{"sectioned": sectioned, "prose": {}} {
		b := Brief{Model: "M", Prompting: prompting, Audio: true, Seconds: 8, Opening: opens("image"), Guides: []string{guide}}
		got := b.Instruction()
		if strings.Contains(got, "Write about ") || !strings.Contains(got, "as the guide below asks") || !strings.Contains(got, "never re-describe it") || strings.Contains(got, "Name the lens") || strings.Contains(got, "state the change") {
			t.Errorf("%s with a guide:\n%s", family, got)
		}
		if h3 := strings.Contains(got, "integrated_multimodal_description:"); h3 != (Structured(prompting)) || h3 == strings.Contains(got, "Write one paragraph") {
			t.Errorf("%s has the wrong form:\n%s", family, got)
		}
		b.Guides = nil
		if got := b.Instruction(); !strings.Contains(got, fmt.Sprintf("Write about %d words.", Words(8, Structured(prompting)))) {
			t.Errorf("%s without a guide has no length:\n%s", family, got)
		}
	}
}

// Facing the viewer and speaking to them are asked for apart, and a request for silence wins.
func TestFacingTheViewerIsNotSpeakingToThem(t *testing.T) {
	t.Parallel()
	const telling, eyes = "Someone in frame speaks to the viewer", "not on the camera"
	for words, want := range map[string]struct{ telling, eyes bool }{
		"She turns, her back to the camera.":                    {false, true},
		"He talks on the phone with his back to the camera.":    {false, true},
		"A short, sharp routine performed to the camera.":       {false, false},
		"She talks to the camera about the garden.":             {true, false},
		"Someone with a microphone holds a street interview.":   {true, false},
		"They tell the viewer one surprising thing about here.": {true, false},
	} {
		b := Brief{Audio: true, Seconds: 8, Opening: &items.Media{Kind: "image"}, Theme: words}
		if got := b.Instruction(); strings.Contains(got, telling) != want.telling || strings.Contains(got, eyes) != want.eyes {
			t.Errorf("%q: speaks %v, eyes kept off the camera %v", words, strings.Contains(got, telling), strings.Contains(got, eyes))
		}
	}
	quiet := Brief{Audio: true, Seconds: 8, Opening: &items.Media{Kind: "image"}, Theme: "She talks to the camera.", Decided: Named("No talking."), Talk: true}
	if got := quiet.Instruction(); strings.Contains(got, telling) || !strings.Contains(got, "Nobody speaks") {
		t.Error("a request for silence lost to the theme")
	}
}

// Only a clear request for the impossible lifts the rule against it.
func TestEverydayWordsKeepTheRuleAgainstTheImpossible(t *testing.T) {
	t.Parallel()
	for words, lifted := range map[string]bool{
		"They walk home at magic hour.":                        false,
		"The storm transforms the street under a surreal sky.": false,
		"She transforms the room with paint.":                  false,
		"The street comes alive as the market opens.":          false,
		"Objects in the scene come alive.":                     true,
		"The chairs move with a mind of their own.":            true,
		"The scene plays in stop motion.":                      true,
		"A dolly zoom on his face.":                            true,
		"The cup levitates.":                                   true,
	} {
		b := Brief{Seconds: 8, Opening: &items.Media{Kind: "image"}, Theme: words}
		if got := !strings.Contains(b.Instruction(), "Let nothing impossible happen"); got != lifted {
			t.Errorf("%q lifted the rule: %v", words, got)
		}
	}
}

// A second reply that only reads less well is tidied and used, through Check and CheckAdapted alike;
// one that is unusable gives way to a usable first one, and fails without it.
func TestAWriterFailsOnlyOverAnUnusablePrompt(t *testing.T) {
	t.Parallel()
	image := &items.Media{Kind: "image"}
	sections := func(description string) string {
		return "integrated_multimodal_description: [Shot 1] The keeper in <Picture 1> " + description + "\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	}
	const lead = h3.FirstFrame + "\n\n"
	h3, ltx := Brief{Prompting: sectioned, Seconds: 8, Opening: image, Theme: "Fast."}, Brief{Seconds: 8, Opening: image, Theme: "Fast."}
	never := ltx
	never.Never = []string{"hats"}
	const hat = "A keeper in a hat turns."
	for _, c := range []struct {
		name          string
		check         func(*Written) string
		first, second string
		// want is the prompt used, "" for none, and asks how often the writer was asked.
		want string
		asks int
	}{
		{"one speaker", h3.Check, sections("smiles and says: <d>[English] Storm.</d>"), "", lead + sections("smiles and (S1) says: <d>[English] Storm.</d>"), 1},
		{"one marked speaker", h3.Check, sections("(S2) smiles and says: <d>[English] Storm.</d>"), "", lead + sections("(S2) smiles and (S2) says: <d>[English] Storm.</d>"), 1},
		{"two speakers", h3.Check, sections("says: <d>[English] Storm.</d> His mate says: <d>[English] Aye.</d>"), "", lead + sections("says: <d>[English] Storm.</d> His mate says: <d>[English] Aye.</d>"), 2},
		{"slow", ltx.Check, "She turns slowly.", "", "She turns.", 2},
		{"slow in H3", h3.Check, sections("slowly turns and says: <d>[English] Go slowly.</d>"), "", lead + sections("turns and (S1) says: <d>[English] Go slowly.</d>"), 2},
		{"other slow wording", ltx.Check, "She lingers.", "", "She lingers.", 2},
		{"cut", ltx.Check, "She turns. The view cuts to a close-up.", "", "She turns. The view cuts to a close-up.", 2},
		{"cut in H3", h3.Check, sections("turns. [Shot 2] His face."), "", lead + sections("turns. [Shot 2] His face."), 2},
		{"rewrite", ltx.CheckAdapted, "She gradually turns.", "", "She turns.", 2},
		{"rewrite with labels", ltx.CheckAdapted, sections("slowly turns."), "", "The keeper in the opening image turns. Waves.", 2},
		{"better second", ltx.Check, "She turns slowly.", "She spins.", "She spins.", 2},
		{"unusable second", never.Check, "She turns slowly.", hat, "She turns.", 2},
		{"failed second", ltx.Check, "She turns slowly.", "error", "She turns.", 2},
		{"never", never.Check, hat, "", "", 2},
		{"never and slow", never.Check, "A keeper in a hat turns slowly.", "", "", 2},
		{"rewrite with a never", never.CheckAdapted, hat, "", "", 2},
		{"empty", ltx.Check, " ", "", "", 2},
		{"no sections", h3.Check, "He turns.", "", "", 2},
		{"no picture", h3.Check, strings.ReplaceAll(sections("turns."), "<Picture 1>", "view"), "", "", 2},
	} {
		asks := 0
		got, err := radiance.Write(t.Context(), nil, func(context.Context, []radiance.ChatMessage) (string, error) {
			reply := c.first
			if asks++; asks == 2 && c.second != "" {
				reply = c.second
			}
			if reply == "error" {
				return "", errors.New("out")
			}
			data, _ := json.Marshal(Written{Prompt: reply})
			return string(data), nil
		}, c.check)
		if asks != c.asks || errors.Is(err, radiance.ErrUnusable) != (c.want == "") || err == nil && got.Prompt != c.want {
			t.Errorf("%s: got %q, %v after %d asks, want %q after %d", c.name, got.Prompt, err, asks, c.want, c.asks)
		}
	}
}

func TestDropSlowLeavesASentenceThatReads(t *testing.T) {
	t.Parallel()
	for prompt, want := range map[string]string{
		"Slowly, she turns.":                         "She turns.",
		"She turns. Gradually the door opens.":       "She turns. The door opens.",
		"She turns, slowly, to him.":                 "She turns, to him.",
		"She turns, slowly.":                         "She turns.",
		"She turns slowly, gradually.":               "She turns.",
		"She turns slowly and smiles.":               "She turns and smiles.",
		"She turns very slowly.":                     "She turns very slowly.",
		"She turns slowly but surely.":               "She turns slowly but surely.",
		"She turns carefully and slowly.":            "She turns carefully and slowly.",
		"She turns. Slowly.":                         "She turns. Slowly.",
		`She turns slowly and says, "Go slowly."`:    `She turns and says, "Go slowly."`,
		"She turns slowly as the music slowly ends.": "She turns as the music slowly ends.",
	} {
		w := Written{Prompt: prompt}
		if (Brief{Theme: "Fast."}).Check(&w); w.Prompt != want {
			t.Errorf("%q became %q, want %q", prompt, w.Prompt, want)
		}
	}
}

// A prompt that has people pose or nothing move in a clip asked to run fast is asked for again by
// name, unless the request asks for that, and stays usable.
func TestCheckNamesWhatStandsStill(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name, theme, prompt, want string
	}{
		{"pose", "", "She lifts the box and holds her pose.", "holds her pose"},
		{"gaze", "", "She gazes into the camera.", "gazes into the camera"},
		{"nothing moves", "", "Rain falls and nothing else moves.", "nothing else moves"},
		{"asked for", "She poses for the camera.", "She holds a pose.", ""},
		{"ruled out", "Nobody holds still, never posing.", "She holds a pose.", "holds a pose"},
		{"spoken", "", `He says, "Nothing moves here." and kicks the door open.`, ""},
		{"a still cat that leaps", "", "The cat stays still, then it leaps onto the shelf.", ""},
	} {
		w := Written{Prompt: c.prompt}
		got := (Brief{Theme: c.theme, Modifiers: []string{"Fast and full of energy."}}).Check(&w)
		if !w.Usable() || (c.want == "") != (got == "") || !strings.Contains(got, c.want) {
			t.Errorf("%s: got %q, want %q named", c.name, got, c.want)
		}
	}
}

// Slow or still wording is refused only where the request asks for speed or the model's guide needs
// force, and the guide never outweighs a call for calm or the picture's own mood.
func TestOnlyAForcefulClipRefusesQuiet(t *testing.T) {
	t.Parallel()
	forceful := []string{"The model needs forceful, full-body motion."}
	for name, c := range map[string]struct {
		brief   Brief
		refused bool
	}{
		"nothing asked":       {Brief{}, false},
		"fast":                {Brief{Theme: "High-energy sprint."}, true},
		"fast asleep":         {Brief{Theme: "The cat is fast asleep."}, false},
		"not fast":            {Brief{Theme: "Nothing fast or frantic."}, false},
		"a slow guide":        {Brief{Guides: []string{"Use slow, gentle camera moves."}}, false},
		"a forceful guide":    {Brief{Guides: forceful}, true},
		"asked calm":          {Brief{Guides: forceful, Theme: "A calm morning."}, false},
		"the picture's mood":  {Brief{Guides: forceful, Decided: Parts{Mood: true}}, false},
		"slow motion refused": {Brief{Theme: "No slow motion."}, true},
	} {
		if got := c.brief.Check(&Written{Prompt: "She slowly lifts her eyes to the window."}); (got != "") != c.refused {
			t.Errorf("%s: %q", name, got)
		}
	}
}

// The writer keeps the model's guide as the Library has it, at the scene's own pace, and is offered
// slow motion only where it is asked for.
func TestInstructionFollowsTheGuideAndThePicture(t *testing.T) {
	t.Parallel()
	const guide, speed = "Use slow, gentle camera moves.", "real-time 1x speed"
	for family, prompting := range map[string]models.Prompting{"sectioned": sectioned, "prose": {}} {
		b := Brief{Model: "M", Prompting: prompting, Seconds: 8, Opening: opens("image"), Guides: []string{guide}}
		got := b.Instruction()
		for _, want := range []string{guide, speed, "as gentle or as brisk as the scene really is", "as calm or as wild as it is", "in which nothing happens"} {
			if !strings.Contains(got, want) {
				t.Errorf("%s lacks %q:\n%s", family, want, got)
			}
		}
		for _, no := range []string{"not its pace", "brisk and decisive", "Never let anyone", "at slow speed"} {
			if strings.Contains(got, no) {
				t.Errorf("%s has %q:\n%s", family, no, got)
			}
		}
		if adapt := b.Adapt("She runs.")[0].Content; !strings.Contains(adapt, guide) || strings.Contains(adapt, "not its pace") {
			t.Errorf("%s adapts without the guide as it is:\n%s", family, adapt)
		}
		b.Theme = "A fast chase."
		if got := b.Instruction(); !strings.Contains(got, "brisk and decisive") {
			t.Errorf("%s ignores the speed asked for:\n%s", family, got)
		}
		b.Theme = "Play it in slow motion."
		if got := b.Instruction(); strings.Contains(got, speed) || strings.Contains(got, "at slow speed") != (Structured(prompting)) {
			t.Errorf("%s ignores the slow motion asked for:\n%s", family, got)
		}
	}
}

// Every writer of a clip is told how people walk, that things stay as they are and that the motion
// runs from the first frame to the last, in words that ask for nothing slow or still.
func TestInstructionKeepsMovementNatural(t *testing.T) {
	t.Parallel()
	for _, rule := range []string{"landing heel to toe", "never double steps", "one clear, achievable path", "match the camera's speed", "held props", "already mid-motion", "through the final frame"} {
		if !strings.Contains(Natural, rule) {
			t.Errorf("the rules lack %q", rule)
		}
	}
	if slow, still := slowCue.FindString(Natural), stillCue.FindString(Natural); slow != "" || still != "" {
		t.Errorf("the rules say %q and %q", slow, still)
	}
	image := opens("image")
	for family, prompting := range map[string]models.Prompting{"sectioned": sectioned, "prose": {}} {
		for name, b := range map[string]Brief{
			"text":   {Scene: "A pier."},
			"image":  {Opening: image},
			"bridge": {Opening: image, Closing: image},
			"slow":   {Opening: image, Theme: "Play it in slow motion."},
		} {
			b.Model, b.Prompting, b.Seconds = "M", prompting, 6
			got := b.Instruction()
			if !strings.Contains(got, Natural) || strings.Contains(got, "cleanly within the shot") {
				t.Errorf("%s from %s lets the clip stop early:\n%s", family, name, got)
			}
			if arrives := strings.Contains(got, "never arriving early"); arrives != (name == "bridge") {
				t.Errorf("%s from %s is told when to reach a closing image: %v", family, name, arrives)
			}
			if adapt := b.Adapt("She runs.")[0].Content; !strings.Contains(adapt, Natural) {
				t.Errorf("%s from %s adapts without the rules:\n%s", family, name, adapt)
			}
		}
	}
}

// Ideas for a clip are asked of what it opens on. The work the person liked shows other people in other
// places, which a clip can't go to, so only their taste's own lines come along.
func TestIdeasAreAskedOfWhatTheClipOpensOn(t *testing.T) {
	t.Parallel()
	person := ideas.Brief{Likes: []string{"a diver on a reef"}, Towards: []string{"a reef"}, Away: []string{"a parade"}, Taste: []string{"What they like: boats"}}
	keeper := &items.Media{Kind: "image", Caption: "A keeper on the rocks"}
	for name, c := range map[string]struct {
		brief Brief
		goal  []string
		opens string
	}{
		"a picture":  {Brief{Opening: keeper}, []string{"starts from the opening image"}, "The picture that is the clip's first frame: {"},
		"one it saw": {Brief{Opening: keeper, Seeing: true}, []string{"is attached", "over what is written of it"}, "The picture that is the clip's first frame: {"},
		"a clip it continues": {Brief{Opening: &items.Media{Kind: "video", Caption: "A keeper on the rocks"}},
			[]string{"carries on from the last frame", "nothing it showed happens again"}, "all of which has already happened: {"},
		"two pictures": {Brief{Opening: keeper, Closing: &items.Media{Kind: "image", Caption: "A lit lamp"}}, []string{"ends on the closing image"}, "and the one that is its last: {"},
		"a scene":      {Brief{Scene: "A keeper on the rocks"}, []string{"starts from the opening scene"}, "The scene the clip opens on: {"},
	} {
		got := c.brief.Ideas(person)
		if !strings.Contains(got.Opens, c.opens) || !strings.Contains(got.Opens, "A keeper on the rocks") || strings.Contains(got.Context, "keeper") {
			t.Errorf("%s: starts from %q with context %q", name, got.Opens, got.Context)
		}
		for _, want := range c.goal {
			if !strings.Contains(got.Goal, want) {
				t.Errorf("%s: the goal lacks %q: %s", name, want, got.Goal)
			}
		}
		if strings.Contains(got.Goal, "attached") != c.brief.Seeing {
			t.Errorf("%s: the goal should speak of an attached frame only where there is one: %s", name, got.Goal)
		}
		if got.Likes != nil || got.Towards != nil || got.Away != nil || !slices.Equal(got.Taste, person.Taste) {
			t.Errorf("%s: kept %+v", name, got)
		}
	}
}

// The writer says itself what its prompt leaves out of the idea. It is asked once more over that, and a
// prompt used all the same has it noted.
func TestAPromptThatLeavesOutItsIdeaIsAskedForAgainOnce(t *testing.T) {
	t.Parallel()
	const half, whole = `{"prompt":"A keeper turns.","left_out":["the gull lands"," "]}`, `{"prompt":"A keeper turns as a gull lands.","left_out":[]}`
	for name, c := range map[string]struct {
		concept string
		replies []string
		want    string
		asks    int
		noted   string
	}{
		"shown":              {"A gull lands.", []string{whole}, "A keeper turns as a gull lands.", 1, "Kept 1"},
		"shown the second":   {"A gull lands.", []string{half, whole}, "A keeper turns as a gull lands.", 2, "Kept 1"},
		"never shown":        {"A gull lands.", []string{half, half}, "A keeper turns.", 2, "Kept 1 · The prompt leaves out of it: the gull lands"},
		"no idea to show":    {"", []string{half}, "A keeper turns.", 1, "Kept 1"},
		"said in a sentence": {"A gull lands.", []string{`{"prompt":"A keeper turns.","left_out":"the gull lands"}`}, "A keeper turns.", 2, "Kept 1 · The prompt leaves out of it: the gull lands"},
		"said to be none":    {"A gull lands.", []string{`{"prompt":"A gull lands.","left_out":["None."]}`}, "A gull lands.", 1, "Kept 1"},
		"none in a word":     {"A gull lands.", []string{`{"prompt":"A gull lands.","left_out":"none"}`}, "A gull lands.", 1, "Kept 1"},
		"empty in a word":    {"A gull lands.", []string{`{"prompt":"A gull lands.","left_out":""}`}, "A gull lands.", 1, "Kept 1"},
		"no list at all":     {"A gull lands.", []string{`{"prompt":"A gull lands.","left_out":false}`}, "A gull lands.", 1, "Kept 1"},
		"more left out the second time": {"A gull lands.", []string{half, `{"prompt":"A keeper sits.","left_out":["the gull lands","the lamp"]}`}, "A keeper turns.", 2,
			"Kept 1 · The prompt leaves out of it: the gull lands"},
		"more left out, but the first cuts": {"A gull lands.", []string{`{"prompt":"A keeper turns. The view cuts to a close-up."}`, half}, "A keeper turns.", 2,
			"Kept 1 · The prompt leaves out of it: the gull lands"},
	} {
		asks, told := 0, ""
		got, err := radiance.Write(t.Context(), nil, func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
			if asks++; len(messages) > 0 {
				told = messages[len(messages)-1].Content
			}
			return c.replies[min(asks, len(c.replies))-1], nil
		}, Brief{Seconds: 8, Concept: c.concept, Opening: &items.Media{Kind: "image"}}.Check)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		idea := provenance.PromptStep{Detail: "Kept 1"}
		got.Note(&idea)
		if got.Prompt != c.want || asks != c.asks || idea.Detail != c.noted {
			t.Errorf("%s: got %q, noted %q after %d asks", name, got.Prompt, idea.Detail, asks)
		}
		if asks == 2 && strings.Contains(c.replies[0], "left_out") && !strings.Contains(told, "the gull lands") {
			t.Errorf("%s: asked again without saying what was left out: %q", name, told)
		}
	}
}

// A writer that sees both of a clip's frames is told which is which.
func TestTheClosingImageIsSeenToo(t *testing.T) {
	t.Parallel()
	b := Brief{Opening: &items.Media{Kind: "image"}, Closing: &items.Media{Kind: "image"}, Seeing: true}
	for _, both := range []bool{false, true} {
		b.SeeingEnd = both
		if got := b.Instruction(); strings.Contains(got, "The closing image is attached after it") != both {
			t.Errorf("both attached %v: %s", both, got)
		}
		if got := b.Ideas(ideas.Brief{}).Goal; strings.Contains(got, "are attached, in that order") != both {
			t.Errorf("both attached %v: %s", both, got)
		}
	}
}

// Whoever names a clip's ideas is told that someone may speak, one person included, where the model has
// sound and nothing settles it, and that nobody speaking is as good. The idea's words then reach the prompt.
func TestIdeasMayTurnOnWhatSomeoneSays(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		brief Brief
		want  string
		open  bool
	}{
		"sound":          {Brief{Audio: true}, "Give the words themselves in the idea.", true},
		"no sound":       {Brief{}, "The clip has no sound, so nobody speaks.", false},
		"asked silent":   {Brief{Audio: true, Decided: Parts{Speech: true, Silent: true}}, "Nobody speaks, as the request asks.", false},
		"asked to speak": {Brief{Audio: true, Decided: Parts{Speech: true}}, "", false},
	} {
		c.brief.Opening = &items.Media{Kind: "image"}
		if goal := c.brief.Ideas(ideas.Brief{}).Goal; !strings.Contains(goal, c.want) || strings.Contains(goal, Speaking) != c.open {
			t.Errorf("%s: %s", name, goal)
		}
	}
	if !strings.Contains(Speaking, "a person on their own included") || !strings.Contains(Speaking, "nobody speaks, and that is just as good") {
		t.Errorf("neither speech nor silence should be the usual answer: %s", Speaking)
	}
	// A voice the idea has isn't taken for one the prompt made up.
	heard := Written{Prompt: "An off-screen voice calls her name."}
	if problem := (Brief{Concept: "An off-screen voice calls her name."}).Check(&heard); problem != "" {
		t.Errorf("the idea's own voice was refused: %s", problem)
	}
	if problem := (Brief{Concept: "She turns."}).Check(&heard); !strings.Contains(problem, "off-screen voice") {
		t.Errorf("a made-up voice was let by: %q", problem)
	}
}
