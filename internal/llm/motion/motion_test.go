package motion

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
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
	for _, want := range []string{"You can't see the image", "look, build and outfit", "its own mood", "it may cut once",
		"The idea, as data: ", "the camera cranes up after him", "Build all of the idea below, in its order", "One event may fill the clip, or grow to up to 3 beats", `"left_out": [`,
		"Additional context and direction", "Keep the coastal mood.", "The person's taste, as data", "Likes: moody coastal realism",
		"integrated_multimodal_description:", `"[Shot 2] At 00:03.000, the camera cuts to`, "(S1) says: <d>[{language}] {their words}.</d>",
		"about 16 spoken words", "non_diegetic_music:", "about 156 words", "film this action the way it is best seen", "never a photograph", "<Picture 1>",
		"any distinctive build that must stay", "stay whole and consistent",
		"move it as the request or the idea says", "The idea decides who speaks", "Say the words the idea gives", "unless a voice from out of frame is asked for or in the idea", "non_diegetic_music: N/A, or, where music is asked for", "a voice that suits them"} {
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
	if themed := brief.Instruction(); !strings.Contains(themed, "one continuous take, or up to 3 shots") ||
		!strings.Contains(themed, "Only where cuts are asked for: begin each later shot") || !strings.Contains(themed, Speaking) {
		t.Errorf("a themed clip opening on a picture without asking for a cut should stay one take:\n%s", themed)
	}
	brief.Theme = ""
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
		{"cut its writer lets by", Brief{Opening: image}, cut, ""},
		{"allowed cut", Brief{Opening: image, Fresh: true, Seconds: 8}, cut, ""},
		{"more shots than fit", Brief{Opening: image}, sections("[Shot 1] The keeper shown in <Picture 1> turns. [Shot 2] His face. [Shot 3] The sea. [Shot 4] The lamp."), "more shots than the clip can hold"},
		{"cut to a closing picture", Brief{Opening: image, Closing: image, Theme: "Cut once."}, strings.Replace(cut, "his face", "<Picture 2>", 1), "more shots than the clip can hold"},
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
	if got := grok.Check(&Written{Prompt: "She turns.", Unasked: events{"a cut to her face"}}); !strings.Contains(got, "nothing asked for: a cut to her face") {
		t.Errorf("a cut its writer says nobody asked for should be asked about: %q", got)
	}
	// How quiet or slow a clip is, is its writer's to say: such words are neither refused nor taken out,
	// whatever the request asks for.
	for _, theme := range []string{"Move naturally.", "A fast, energetic dance.", "No slow motion."} {
		for _, prompt := range []string{"She turns slowly while the background remains still.", "The camera pushes in with small amplitude at slow speed toward her hands.", "She lifts the cup, her sleeve lagging a beat behind."} {
			w := Written{Prompt: prompt}
			if got := (Brief{Seconds: 8, Opening: image, Theme: theme}).Check(&w); got != "" || w.Prompt != prompt {
				t.Errorf("%q: %q became %q, %q", theme, prompt, w.Prompt, got)
			}
		}
	}
	bridge := Brief{Prompting: sectioned, Seconds: 8, Opening: image, Closing: image}
	if got := bridge.Instruction(); !strings.Contains(got, "end it on the composition <Picture 2> shows") {
		t.Errorf("an H3 bridge should name its closing picture:\n%s", got)
	}
}

// A long clip is a scene of several beats, with more shots and words than a moment holds, and
// must never contradict multi-beat progression with single-take rules.
func TestLongClipsAreScenes(t *testing.T) {
	long := Brief{Model: "MiniMax H3", Prompting: sectioned, Audio: true, Seconds: 30, Scene: "A woman in a red coat runs for a train.", Fresh: true}
	got := long.Instruction()
	for _, want := range []string{"This is a long clip", "4 to 6 beats", "4 to 6 distinct sequential shots of at least 3 seconds", "name everyone, the place and the light again", "keep each spoken line inside one shot", "about 450 words", "about 60 spoken words"} {
		if !strings.Contains(got, want) {
			t.Errorf("a long clip's instruction lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "never to a new event; one continuous take is fine") {
		t.Errorf("a long clip's instruction must not contradict multi-beat progression:\n%s", got)
	}
	singleShot := "integrated_multimodal_description: [Shot 1] The woman in the red coat walks slowly.\n\noverall_soundscape: Footsteps.\n\nnon_diegetic_music: N/A"
	if problem := long.Check(&Written{Prompt: singleShot}); !strings.Contains(problem, "This is a long clip") {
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

func TestBriefEnforcesNever(t *testing.T) {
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

	// H3 bridges must reference <Picture 2>.
	bridge := Brief{Model: "MiniMax H3", Prompting: sectioned, Seconds: 8, Opening: image, Closing: image}
	noEnd := "integrated_multimodal_description: [Shot 1] The keeper shown in <Picture 1> lifts his lantern.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	if got := bridge.Check(&Written{Prompt: noEnd}); !strings.Contains(got, "<Picture 2>") {
		t.Errorf("H3 bridge without <Picture 2> should be rejected, got %q", got)
	}
}

// Beats grow with the clip, at about one every 2 to 3 seconds, and an instruction brings its own.
func TestBeatsFollowTheLengthAndTheInstruction(t *testing.T) {
	t.Parallel()
	for seconds, want := range map[float64][2]int{4: {1, 2}, 5: {1, 3}, 8: {1, 3}, 10: {1, 4}, 15: {4, 5}, 30: {4, 6}, 40: {6, 8}} {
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

// A clip is told its idea where one was chosen, and what a LoRA or its chat leads; without any it is
// told no story, mood or move.
func TestInstructionTellsWhatLeadsTheClip(t *testing.T) {
	t.Parallel()
	const idea = "A gull lands on the rail and he backs away; the camera slides with him"
	for name, c := range map[string]struct {
		brief       Brief
		has, hasNot []string
	}{
		"idea": {Brief{Concept: idea}, []string{idea, "move it as the request or the idea says"}, nil},
		"LoRA": {Brief{LoRAs: []string{"sway (Sway)"}, LeadLoRAs: []string{"sway"}, Strengths: "swaying cloth", Approach: "Start over."},
			[]string{"This is made to show what sway can do", "does best, as data: swaying cloth", "Start over."}, []string{"The idea, as data"}},
		"chat":              {Brief{Context: "They said the storm breaks next.", ChatLed: true}, []string{"Where the request doesn't say what happens", "leads this clip"}, nil},
		"theme before chat": {Brief{Context: "They said the storm breaks next.", ChatLed: true, Decided: Parts{Events: true}}, nil, []string{"leads this clip"}},
		"picture's own mood": {Brief{Audio: true, Seconds: 8, Theme: "Follow the picture.", Guides: []string{"Name the lens."}, Recent: []string{"A kite snaps its string."},
			Decided: Parts{Events: true, Speech: true}},
			[]string{"as calm or as wild as it is", "Name the lens.", "A kite snaps its string.", "real-time 1x speed"},
			[]string{"brisk and decisive", "The idea, as data", "play it as", "Lean toward this energy", "lead camera move is"}},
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

// Studio keeps a storyboard's shot to one take, whatever its prompt asks: its writer hears of no cuts, and
// one it writes all the same is refused.
func TestAStoryboardsShotIsOneTake(t *testing.T) {
	t.Parallel()
	prompt := func(description string) *Written {
		return &Written{Prompt: h3.Description + " " + description + "\n\n" + h3.Soundscape + " Gulls.\n\n" + h3.Labels[2] + " N/A"}
	}
	b := Brief{Model: "h3", Prompting: models.Prompting{Format: h3.Sections, Cuts: true}, Seconds: 12, Opening: opens("image"), Theme: "He turns, cut to his face", Directed: true, OneTake: true}
	got := b.Instruction()
	for _, never := range []string{"cuts are asked for", "over the rest of this, on cuts", "[Shot 2]"} {
		if strings.Contains(got, never) {
			t.Errorf("the writer is told %q: %s", never, got)
		}
	}
	if !strings.Contains(got, "12 seconds: one continuous take.") {
		t.Errorf("the writer isn't told of one take: %s", got)
	}
	cut := "[Shot 1] The keeper shown in <Picture 1> turns. [Shot 2] At 00:03.000, the camera cuts to his face."
	if why := b.Check(prompt(cut)); !strings.Contains(why, "write no later [Shot 2]") {
		t.Errorf("a cut was answered %q", why)
	}
	if why := b.Check(prompt("[Shot 1] The keeper shown in <Picture 1> turns.")); why != "" {
		t.Errorf("one take was answered %q", why)
	}
	b.OneTake = false
	if why := b.Check(prompt(cut)); why != "" {
		t.Errorf("a clip that may cut was answered %q", why)
	}
}

// A prompt written for another model keeps its cuts in this one's form, though the clip opens on a picture.
func TestAnAdaptedPromptKeepsItsCuts(t *testing.T) {
	t.Parallel()
	b := Brief{Model: "h3", Prompting: models.Prompting{Format: h3.Sections}, Seconds: 8, Opening: opens("image")}
	got := b.Adapt("The keeper turns. Cut to his face, close.")[0].Content
	if !strings.Contains(got, "the cuts, the mood") || strings.Contains(got, "continuous take") {
		t.Errorf("asked for with %s", got)
	}
	reply := &Written{Prompt: h3.Description + " [Shot 1] The keeper shown in <Picture 1> turns. [Shot 2] At 00:03.000, the camera cuts to his face.\n\n" + h3.Soundscape + " Gulls.\n\n" + h3.Labels[2] + " N/A"}
	if why := b.CheckAdapted(reply); why != "" || !strings.Contains(reply.Prompt, "[Shot 2]") {
		t.Errorf("its cut was answered %q, leaving %q", why, reply.Prompt)
	}
}

// A new clip may cut where its model holds people across one, and any that doesn't end on a picture may
// where its request asks for it, which its writer reads for itself.
func TestShotsFollowTheModelAndTheLength(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		brief       Brief
		usual, most int
	}{
		"picture":          {Brief{Fresh: true, Seconds: 10, Opening: opens("image")}, 1, 4},
		"picture, short":   {Brief{Fresh: true, Seconds: 4, Opening: opens("image")}, 1, 1},
		"H3 short":         {Brief{Fresh: true, Prompting: sectioned, Seconds: 5, Opening: opens("image")}, 1, 2},
		"H3":               {Brief{Fresh: true, Prompting: sectioned, Seconds: 8, Opening: opens("image")}, 2, 3},
		"H3 long":          {Brief{Fresh: true, Prompting: sectioned, Seconds: 30, Opening: opens("image")}, 6, 6},
		"H3 rewritten":     {Brief{Prompting: sectioned, Seconds: 8, Opening: opens("image")}, 1, 3},
		"H3 to a closing":  {Brief{Fresh: true, Prompting: sectioned, Seconds: 8, Opening: opens("image"), Closing: opens("image")}, 1, 1},
		"words, short":     {Brief{Fresh: true, Seconds: 5}, 1, 2},
		"words":            {Brief{Fresh: true, Seconds: 10}, 2, 4},
		"words, long":      {Brief{Fresh: true, Seconds: 30}, 6, 6},
		"words, rewritten": {Brief{Seconds: 10}, 4, 4},
	} {
		if usual, most := c.brief.shots(); usual != c.usual || most != c.most {
			t.Errorf("%s: %d shots and %d at most, want %d and %d", name, usual, most, c.usual, c.most)
		}
	}
}

// What a request means is for the writer that reads it: whatever its words, it is told the same rules, each
// with what lifts it. Only what a template states changes them.
func TestTheWriterReadsWhatTheRequestAsksFor(t *testing.T) {
	t.Parallel()
	brief := func(words string) Brief {
		return Brief{Model: "M", Audio: true, Seconds: 8, Opening: opens("image"), Theme: words}
	}
	rules := func(words string) string {
		return strings.ReplaceAll(brief(words).Instruction(), "Theme: "+words, "")
	}
	plain := rules("She waits.")
	for _, words := range []string{"She talks to the camera.", "Quick cuts, no talking.", "The cup levitates.", "One continuous take.", "Elle parle à la caméra."} {
		if rules(words) != plain {
			t.Errorf("%q changed what the writer is told", words)
		}
	}
	for _, want := range []string{"on cuts, the camera, who speaks and to whom, if anyone, and what could never happen", "shots of at least 2 seconds where cuts are asked for",
		"Eyes and words go to what they are doing or whom they are with, not the camera.", "Let nothing impossible happen.", "a person on their own included", `"unasked": [`} {
		if !strings.Contains(plain, want) {
			t.Errorf("the writer isn't told %q:\n%s", want, plain)
		}
	}
	for name, c := range map[string]struct {
		brief       Brief
		has, hasNot string
	}{
		"silent":              {Brief{Decided: Parts{Speech: true, Silent: true}}, "Nobody speaks, as the theme or a modifier asks, unless the person's own words", Speaking},
		"asked":               {Brief{Decided: Parts{Speech: true}}, "Speech is as the theme or a modifier asks", Speaking},
		"an idea":             {Brief{Concept: "She curses the gull."}, "where it has nobody speak, nobody does", Speaking},
		"asked, with an idea": {Brief{Concept: "She curses the gull.", Decided: Parts{Speech: true}}, "The idea decides who speaks", "Speech is as the theme"},
		"talk":                {Brief{Talk: true}, "only where the theme needs two", Speaking},
		"talk, with an idea":  {Brief{Talk: true, Concept: "She curses the gull."}, "People speak, as the theme or a modifier asks", "only where the theme needs two"},
	} {
		c.brief.Audio, c.brief.Opening = true, opens("image")
		if got := c.brief.Instruction(); !strings.Contains(got, c.has) || strings.Contains(got, c.hasNot) {
			t.Errorf("%s:\n%s", name, got)
		}
	}
}

// Only a clip the person directs, with no idea chosen, has its writer say whether what happens is open.
func TestTheWriterSaysWhatIsLeftOpen(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		brief Brief
		reply string
		want  bool
	}{
		"open":      {Brief{Directed: true}, `true`, true},
		"in quotes": {Brief{Directed: true}, `"true"`, true},
		"told":      {Brief{Directed: true}, `false`, false},
		"no answer": {Brief{Directed: true}, `["?"]`, false},
		"an idea":   {Brief{Directed: true, Concept: "A gull lands."}, `true`, false},
		"a theme":   {Brief{}, `true`, false},
	} {
		c.brief.Opening = opens("image")
		if asked := strings.Contains(c.brief.Instruction(), `"open": <true`); asked != (c.brief.Directed && c.brief.Concept == "") {
			t.Errorf("%s: asked %v", name, asked)
		}
		var w Written
		if err := json.Unmarshal([]byte(`{"prompt":"The camera pushes in.","open":`+c.reply+`}`), &w); err != nil {
			t.Fatal(err)
		}
		if problem := c.brief.Check(&w); problem != "" || bool(w.Open) != c.want {
			t.Errorf("%s: open %v, %q", name, w.Open, problem)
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
		if strings.Contains(got, "Write about ") || !strings.Contains(got, "as the guide below asks") || !strings.Contains(got, guide) || !strings.Contains(got, "This prompt is for a clip that opens on a picture:") {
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
	const hat, cut = "A keeper in a hat turns.", "She turns. The view cuts to a close-up."
	unasked := func(prompt string) (found events) {
		if prompt == cut {
			found = events{"the cut"}
		}
		return found
	}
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
		{"slow", ltx.Check, "She turns slowly.", "", "She turns slowly.", 1},
		{"slow in H3", h3.Check, sections("slowly turns and says: <d>[English] Go slowly.</d>"), "", lead + sections("slowly turns and (S1) says: <d>[English] Go slowly.</d>"), 1},
		{"holding still", ltx.Check, "She holds her pose and gazes at the camera; nothing else moves.", "", "She holds her pose and gazes at the camera; nothing else moves.", 1},
		{"cut", ltx.Check, cut, "", cut, 2},
		{"too many shots in H3", h3.Check, sections("turns. [Shot 4] His face."), "", lead + sections("turns. [Shot 4] His face."), 2},
		{"rewrite", ltx.CheckAdapted, "She gradually turns.", "", "She gradually turns.", 1},
		{"rewrite with labels", ltx.CheckAdapted, sections("slowly turns."), "", "The keeper in the opening image slowly turns. Waves.", 2},
		{"better second", ltx.Check, cut, "She spins.", "She spins.", 2},
		{"unusable second", never.Check, cut, hat, cut, 2},
		{"failed second", ltx.Check, cut, "error", cut, 2},
		{"never", never.Check, hat, "", "", 2},
		{"never and slow", never.Check, "A keeper in a hat turns slowly.", "", "", 2},
		{"rewrite with a never", never.CheckAdapted, hat, "", "", 2},
		{"empty", ltx.Check, " ", "", "", 2},
		{"no sections", h3.Check, "He turns.", "", "", 2},
		{"no picture", h3.Check, strings.ReplaceAll(sections("turns."), "<Picture 1>", "view"), "", "", 2},
	} {
		asks := 0
		got, _, err := asking.Write(t.Context(), nil, func(context.Context, []radiance.ChatMessage) (string, error) {
			reply := c.first
			if asks++; asks == 2 && c.second != "" {
				reply = c.second
			}
			if reply == "error" {
				return "", errors.New("out")
			}
			data, _ := json.Marshal(Written{Prompt: reply, Unasked: unasked(reply)})
			return string(data), nil
		}, c.check)
		if asks != c.asks || errors.Is(err, asking.ErrUnusable) != (c.want == "") || err == nil && got.Prompt != c.want {
			t.Errorf("%s: got %q, %v after %d asks, want %q after %d", c.name, got.Prompt, err, asks, c.want, c.asks)
		}
	}
}

// The writer keeps the model's guide as the Library has it, at the scene's own pace, and is offered no
// list to pick its camera, light or background from.
func TestInstructionFollowsTheGuideAndThePicture(t *testing.T) {
	t.Parallel()
	const guide = "Use slow, gentle camera moves."
	for family, prompting := range map[string]models.Prompting{"sectioned": sectioned, "prose": {}} {
		for _, guides := range [][]string{{guide}, nil} {
			for _, opening := range []*items.Media{opens("image"), nil} {
				b := Brief{Model: "M", Prompting: prompting, Seconds: 8, Opening: opening, Guides: guides, Theme: "A fast chase."}
				got := b.Instruction()
				for _, want := range append([]string{"real-time 1x speed", "as quiet or as wild as the scene", "slow motion only where", "film this action the way it is best seen"}, guides...) {
					if !strings.Contains(got, want) {
						t.Errorf("%s lacks %q:\n%s", family, want, got)
					}
				}
				for _, no := range []string{"whip pan", "crane", "rack focus", "low angle", "overhead", "extreme close-up", "headlights", "steam", "passers-by", "an obstacle", "nothing happens", "brisk and decisive"} {
					if strings.Contains(strings.ToLower(got), no) {
						t.Errorf("%s has %q:\n%s", family, no, got)
					}
				}
			}
		}
		b := Brief{Model: "M", Prompting: prompting, Seconds: 8, Opening: opens("image"), Guides: []string{guide}}
		if adapt := b.Adapt("She runs.")[0].Content; !strings.Contains(adapt, guide) {
			t.Errorf("%s adapts without the guide as it is:\n%s", family, adapt)
		}
	}
}

// Every writer of a clip is told how people walk, that things stay as they are, and that the picture is
// alive from its first frame to its last, however quiet: calm is the scene's to choose, a freeze isn't.
func TestInstructionKeepsMovementNatural(t *testing.T) {
	t.Parallel()
	for _, rule := range []string{"each foot lands", "in its own gait", "one clear path", "its subject's pace", "held props", "from its first frame to its last", "still breathes", "as quiet or as wild as the scene"} {
		if !strings.Contains(Natural, rule) {
			t.Errorf("the rules lack %q", rule)
		}
	}
	for _, forced := range []string{"already mid-motion", "settling", "no opening hold"} {
		if strings.Contains(Natural, forced) {
			t.Errorf("the rules still refuse calm with %q", forced)
		}
	}
	image := opens("image")
	for family, prompting := range map[string]models.Prompting{"sectioned": sectioned, "prose": {}} {
		for name, b := range map[string]Brief{"text": {Scene: "A pier."}, "image": {Opening: image}, "bridge": {Opening: image, Closing: image}} {
			b.Model, b.Prompting, b.Seconds = "M", prompting, 6
			got := b.Instruction()
			if !strings.Contains(got, Natural) {
				t.Errorf("%s from %s lacks the rules:\n%s", family, name, got)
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
		"a chat's picture": {Brief{Opening: keeper, ChatLed: true, Context: "They said the storm breaks next."}, []string{"the conversation leads the clip: each idea is a next moment of it"},
			"The picture that is the clip's first frame: {"},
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
		"something left out, but the second opens elsewhere": {"A gull lands.", []string{half, `{"prompt":"A gull sits by the keeper.","left_out":[],"not_there":["the gull"]}`}, "A keeper turns.", 2,
			"Kept 1 · The prompt leaves out of it: the gull lands"},
		"more left out, but the first cuts": {"A gull lands.", []string{`{"prompt":"A keeper turns. The view cuts to a close-up.","unasked":["the cut"]}`, half}, "A keeper turns.", 2,
			"Kept 1 · The prompt leaves out of it: the gull lands"},
	} {
		asks, told := 0, ""
		got, _, err := asking.Write(t.Context(), nil, func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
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
		"sound":          {Brief{Audio: true}, "or that nobody does, that is so. " + Speaking + " Give the words themselves in the idea.", true},
		"no sound":       {Brief{}, "The clip has no sound, so nobody speaks.", false},
		"asked silent":   {Brief{Audio: true, Decided: Parts{Speech: true, Silent: true}}, "Nobody speaks, as the theme or a modifier asks", false},
		"asked to speak": {Brief{Audio: true, Decided: Parts{Speech: true}}, "", false},
		"about talking":  {Brief{Audio: true, Talk: true, Decided: Parts{Speech: true}}, "only where the theme needs two; with nobody in frame", false},
	} {
		c.brief.Opening = &items.Media{Kind: "image"}
		if goal := c.brief.Ideas(ideas.Brief{}).Goal; !strings.Contains(goal, c.want) || strings.Contains(goal, Speaking) != c.open {
			t.Errorf("%s: %s", name, goal)
		}
	}
	if !strings.Contains(Speaking, "a person on their own included") || !strings.Contains(Speaking, "nobody speaks, and that is just as good") {
		t.Errorf("neither speech nor silence should be the usual answer: %s", Speaking)
	}
}

// A clip opens on its picture as it is, or the model cuts away from it at once. The writer is told so, says
// itself what its prompt opens on that isn't there, and is asked once more over that.
func TestAClipOpensOnWhatItsPictureShows(t *testing.T) {
	t.Parallel()
	picture := &items.Media{Kind: "image"}
	if got := (Brief{Opening: picture, Seeing: true}).Instruction(); !strings.Contains(got, "nobody and nothing it doesn't show") || !strings.Contains(got, `"not_there": [`) {
		t.Errorf("the writer isn't held to the picture:\n%s", got)
	}
	if got := (Brief{Opening: picture}).Instruction(); !strings.Contains(got, "nobody and nothing it doesn't show") || strings.Contains(got, "not_there") {
		t.Errorf("a writer that can't see the picture is asked what isn't in it:\n%s", got)
	}
	if got := (Brief{Scene: "A pier."}).Instruction(); strings.Contains(got, "not_there") || strings.Contains(got, "cut away from the image") {
		t.Errorf("a clip from words alone is held to a picture:\n%s", got)
	}
	// Whatever a theme asks for, the clip still opens on its picture, and ends on the one it has for that.
	for name, c := range map[string]struct {
		brief Brief
		keeps string
		fills bool
	}{
		"picture":  {Brief{Opening: picture}, "Even then the clip opens on its image exactly as it is, framing included", true},
		"pictures": {Brief{Opening: picture, Closing: picture}, "Even then the clip opens and ends on its images exactly as they are", false},
		"words":    {Brief{Scene: "A pier."}, "wins over the rest of this, on cuts, the camera, who speaks and to whom, if anyone, and what could never happen.", true},
	} {
		c.brief.Theme = "Open on a close-up of the lamp."
		if got := c.brief.Instruction(); !strings.Contains(got, c.keeps) || strings.Contains(got, "What happens fills the clip.") != c.fills {
			t.Errorf("%s: the theme takes the first frame, or what happens is spread wrongly:\n%s", name, got)
		}
	}
	if goal := (Brief{Opening: picture}).Ideas(ideas.Brief{}).Goal; !strings.Contains(goal, "that the first frame doesn't show") {
		t.Errorf("the ideas may start with more than the picture has: %s", goal)
	}
	const dog = `{"prompt":"A keeper stands with a dog.","not_there":["the dog"]}`
	for name, c := range map[string]struct {
		opening *items.Media
		replies []string
		want    string
		asks    int
		noted   string
	}{
		"mended":     {picture, []string{dog, `{"prompt":"A dog trots up to the keeper.","not_there":[]}`}, "A dog trots up to the keeper.", 2, ""},
		"not mended": {picture, []string{dog, dog}, "A keeper stands with a dog.", 2, "The prompt opens on what the picture doesn't show: the dog"},
		"no picture": {nil, []string{dog}, "A keeper stands with a dog.", 1, ""},
	} {
		asks := 0
		got, _, err := asking.Write(t.Context(), nil, func(context.Context, []radiance.ChatMessage) (string, error) {
			asks++
			return c.replies[min(asks, len(c.replies))-1], nil
		}, Brief{Seconds: 8, Opening: c.opening}.Check)
		var idea provenance.PromptStep
		got.Note(&idea)
		if err != nil || got.Prompt != c.want || asks != c.asks || idea.Detail != c.noted {
			t.Errorf("%s: got %q, noted %q, %v after %d asks", name, got.Prompt, idea.Detail, err, asks)
		}
	}
}

// A clip's ideas are kept apart from what happened in the person's latest clips, not from their pictures.
func TestIdeasStayApartFromWhatClipsShowed(t *testing.T) {
	t.Parallel()
	got := Brief{Opening: &items.Media{Kind: "image"}, Recent: []string{"He slips."}}.Ideas(ideas.Brief{
		Recent: []string{"A pier at dawn, 35mm", "clip"}, Beside: []string{"She rows."},
		Clips: []string{"integrated_multimodal_description: [Shot 1] Live-action, the keeper shown in <Picture 1>. He drops the lantern and it rolls off the pier into the water.\n\noverall_soundscape: Waves."}})
	if len(got.Recent) != 1 || !strings.HasPrefix(got.Recent[0], "He drops the lantern") || strings.Contains(got.Recent[0], "Waves") || got.Clips != nil {
		t.Errorf("kept apart from %q and %q", got.Recent, got.Clips)
	}
	if !slices.Equal(got.Beside, []string{"She rows.", "He slips."}) {
		t.Errorf("kept beside %q", got.Beside)
	}
}

// What happened in a clip tells its ending as well as its start, however long its prompt.
func TestWhatHappenedKeepsTheEnding(t *testing.T) {
	t.Parallel()
	long := "integrated_multimodal_description: [Shot 1] Live-action, the keeper shown in <Picture 1>. He strikes a match in the wind and " + strings.Repeat("the flame gutters and he tries again, ", 40) + "then the lamp floods the bay.\n\noverall_soundscape: Waves."
	recent := Brief{Opening: &items.Media{Kind: "image"}}.Ideas(ideas.Brief{Clips: []string{long, "She rows."}}).Recent
	if len(recent) != 2 || !strings.HasPrefix(recent[0], "He strikes a match") || !strings.HasSuffix(recent[0], "the lamp floods the bay.") || len([]rune(recent[0])) > 610 || recent[1] != "She rows." {
		t.Errorf("told as %q", recent)
	}
}

// Each shape a writer may give a sectioned prompt in is read where its sections are all there, in one call. A reply
// that lost one is asked for again, as Studio never makes one up.
func TestASectionIsLostOnlyWhereItsWriterLeftItOut(t *testing.T) {
	t.Parallel()
	const description, sound, music = "integrated_multimodal_description: [Shot 1] She walks.", "overall_soundscape: Waves.", "non_diegetic_music: N/A"
	const whole = description + `\n\n` + sound + `\n\n` + music
	const lacks, broken = "lacks H3's overall_soundscape section", "held no JSON object"
	for name, c := range map[string]struct{ reply, problem string }{
		"as asked":                     {`{"prompt": "` + whole + `", "summary": "She walks"}`, ""},
		"sections as fields":           {`{"prompt": "` + description + `", "overall_soundscape": "Waves.", "non_diegetic_music": "N/A", "unasked": []}`, ""},
		"fields named with colons":     {`{"prompt": "` + description + `", "overall_soundscape:": "Waves.", "non_diegetic_music:": "N/A"}`, ""},
		"every section a field":        {`{"integrated_multimodal_description": "[Shot 1] She walks.", "overall_soundscape": "Waves.", "non_diegetic_music": "N/A"}`, ""},
		"the prompt an object":         {`{"prompt": {"integrated_multimodal_description": "[Shot 1] She walks.", "overall_soundscape": "Waves.", "non_diegetic_music": "N/A"}}`, ""},
		"an object in an object":       {`{"prompt": {"prompt": "` + whole + `"}}`, ""},
		"bold labels":                  {`{"prompt": "integrated_multimodal_description: [Shot 1] She walks.\n\n**overall_soundscape**: Waves.\n\n**non_diegetic_music**: N/A"}`, ""},
		"labels in another case":       {`{"prompt": "integrated_multimodal_description: [Shot 1] She walks.\n\nOverall_Soundscape: Waves.\n\nNon_Diegetic_Music: N/A"}`, ""},
		"left out":                     {`{"prompt": "` + description + `", "summary": "She walks"}`, lacks},
		"a field that holds no text":   {`{"prompt": "` + description + `", "overall_soundscape": null, "non_diegetic_music": "N/A"}`, lacks},
		"after the object":             {`{"prompt": "` + description + `"} ` + "\n\n" + sound + "\n\n" + music, lacks},
		"prompt twice, sound first":    {`{"prompt": "` + sound + `", "prompt": "` + description + `"}`, lacks},
		"prompt twice, sound last":     {`{"prompt": "` + description + `", "prompt": "` + sound + `"}`, "lacks H3's integrated_multimodal_description section"},
		"newlines that aren't escaped": {`{"prompt": "` + strings.ReplaceAll(whole, `\n`, "\n") + `"}`, broken},
		"cut short":                    {`{"prompt": "` + description + `\n\noverall_sound`, broken},
	} {
		asks, told := 0, ""
		got, _, err := asking.Write(t.Context(), nil, func(_ context.Context, sent []radiance.ChatMessage) (string, error) {
			if asks++; asks == 1 {
				return c.reply, nil
			}
			told = sent[len(sent)-1].Content
			return `{"prompt": "` + whole + `"}`, nil
		}, Brief{Prompting: sectioned, Seconds: 5}.Check)
		if want := strings.ReplaceAll(whole, `\n`, "\n"); err != nil || got.Prompt != want {
			t.Errorf("%s: got %q, %v, want %q", name, got.Prompt, err, want)
		}
		if (asks == 1) != (c.problem == "") || !strings.Contains(told, c.problem) {
			t.Errorf("%s: asked %d times and told %q, want %q", name, asks, told, c.problem)
		}
	}
}

// The labels look like fields of a reply, so its shape says they belong in the prompt.
func TestTheReplysShapeKeepsSectionsInThePrompt(t *testing.T) {
	t.Parallel()
	for _, prompting := range []models.Prompting{{}, sectioned} {
		b := Brief{Model: "M", Prompting: prompting, Seconds: 8}
		for _, got := range []string{b.Instruction(), b.Adapt("She walks.")[0].Content} {
			if strings.Contains(got, `{"prompt": "<all three sections>"`) != Structured(prompting) || strings.Contains(got, `{"prompt": "<the prompt>"`) == Structured(prompting) {
				t.Errorf("%+v: the reply has the wrong shape:\n%s", prompting, got)
			}
		}
	}
}
