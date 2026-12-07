package chat

import (
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// motionCase is an image to animate with sound, and what its motion prompt must ground in.
type motionCase struct {
	Name    string   `json:"name"`
	Caption string   `json:"caption"`
	Prompt  string   `json:"prompt"`
	Family  string   `json:"family"`
	Theme   string   `json:"theme"`
	Seconds float64  `json:"seconds"`
	People  bool     `json:"people"`
	Subject []string `json:"subject"`
}

// singleTakeThemes may carry a clip of any length in one shot; every other theme cuts from 5 seconds.
var singleTakeThemes = []string{"animate:cinematic", "animate:atmosphere", "animate:reveal"}

var (
	h3Shot    = regexp.MustCompile(`\[Shot (\d+)\](?: At (\d\d):(\d\d\.\d{3}),)?`)
	h3Speech  = regexp.MustCompile(`\(S\d(?:,S\d)*\)[^<]{0,80}says[^<]{0,40}:\s*<d>\[[A-Za-z]+\] ([^<]+)</d>`)
	quoted    = regexp.MustCompile(`"([^"]+)"|“([^”]+)”`)
	saysQuote = regexp.MustCompile(`\bsays,?\s*"`)
	proseCut  = regexp.MustCompile(`\b(cuts? to|cuts back|hard cut)\b`)
	soundCue  = regexp.MustCompile(`\b(sound|sounds|ambience|ambient|hum|hums|hiss|hisses|crackle|crackles|rustle|rustles|clink|clinks|footsteps|chirp|chirps|roar|roars|murmur|creak|creaks|thud|thuds|patter|patters|drum|drums|howls|whir|sizzle|sizzles|music|rumble|rumbles|buzz|buzzes|drip|drips|clatter|clatters|bark|barks|snap|echo|echoes|whoosh)\b`)
	filler    = regexp.MustCompile(`\b(stunning|breathtaking|masterpiece|epic|smooth|dynamic)\b`)
	idle      = regexp.MustCompile(`\b(breathes|breathing|sways|swaying|blinks|smiles at the camera|looks into the lens|into the camera)\b`)
)

// spoken is a motion prompt's spoken lines: H3's <d> lines, or quoted ones in prose.
func spoken(family, prompt string) []string {
	var lines []string
	if family == h3Family {
		for _, match := range h3Speech.FindAllStringSubmatch(prompt, -1) {
			lines = append(lines, match[1])
		}
		return lines
	}
	for _, match := range quoted.FindAllStringSubmatch(prompt, -1) {
		lines = append(lines, match[1]+match[2])
	}
	return lines
}

// h3Shots checks H3's sections and shot markers, and counts the shots.
func h3Shots(c motionCase, prompt string, fail func(string, bool)) int {
	fail("first frame", !strings.HasPrefix(prompt, h3FirstFrame+"\n\n"))
	description := strings.Index(prompt, "integrated_multimodal_description: [Shot 1]")
	soundscape := strings.Index(prompt, "\n\noverall_soundscape: ")
	music := strings.Index(prompt, "\n\nnon_diegetic_music: ")
	ordered := description >= 0 && soundscape > description && music > soundscape
	fail("sections", !ordered)
	if !ordered {
		return 1
	}
	shots := h3Shot.FindAllStringSubmatch(prompt[description:soundscape], -1)
	last, bad := 0.0, false
	for i, shot := range shots {
		number, _ := strconv.Atoi(shot[1])
		if number != i+1 || (i == 0) != (shot[2] == "") {
			bad = true
			continue
		}
		if i > 0 {
			minutes, _ := strconv.ParseFloat(shot[2], 64)
			at, _ := strconv.ParseFloat(shot[3], 64)
			at += 60 * minutes
			bad = bad || at < last+1.5 || at > c.Seconds-1.5
			last = at
		}
	}
	fail("cut times", bad)
	fail("soundscape", strings.HasPrefix(prompt[soundscape+len("\n\noverall_soundscape: "):], "N/A"))
	return len(shots)
}

// checkMotion names the new rules a motion prompt breaks: grounding, camera language, shot
// structure for the clip's length, dialogue where the theme and frame call for it, the model's
// format, sound, and the word budget.
func checkMotion(c motionCase, prompt string) []string {
	text := strings.ToLower(prompt)
	var failed []string
	fail := func(check string, bad bool) {
		if bad {
			failed = append(failed, check)
		}
	}
	h3 := c.Family == h3Family
	fail("grounded", !slices.ContainsFunc(c.Subject, func(word string) bool { return strings.Contains(text, word) }))
	fail("camera", !names(text, cameraMoves) && !strings.Contains(text, "static"))
	shots := 1
	if h3 {
		shots = h3Shots(c, prompt, fail)
	} else {
		shots += len(proseCut.FindAllString(text, -1))
	}
	fail("too many shots", shots > clipShots(c.Seconds))
	fail("one shot", shots < 2 && c.Seconds >= 5 && !slices.Contains(singleTakeThemes, c.Theme))
	lines := spoken(c.Family, prompt)
	fail("no dialogue", len(lines) == 0 && c.People && c.Theme == "animate:dialogue")
	fail("dialogue without a speaker", len(lines) > 0 && !c.People)
	fail("dialogue format", h3 && saysQuote.MatchString(prompt))
	speech := 0
	for _, line := range lines {
		speech += len(strings.Fields(line))
	}
	fail("too much speech", speech > clipSpeech(c.Seconds)*3/2)
	fail("sound", !h3 && !soundCue.MatchString(text))
	fail("filler", filler.MatchString(text))
	fail("idle", idle.MatchString(text))
	count, budget := len(strings.Fields(prompt)), clipWords(c.Seconds, h3)
	fail("length", count < budget/3 || count > budget*3/2)
	return failed
}

// checkIdeas names the rules a set of motion ideas breaks: at least three kinds, each idea doing
// what its kind promises, dialogue offered when someone could speak, complete directions, and no
// two ideas paraphrasing each other.
func checkIdeas(c motionCase, ideas []motionIdea) []string {
	var failed []string
	kinds := map[string]bool{}
	for i, idea := range ideas {
		approach := strings.ToLower(idea.Approach)
		if !fitsApproach(approach, idea.Request) {
			failed = append(failed, "unfit: "+idea.Label)
			continue
		}
		kinds[approach] = true
		if count := len(strings.Fields(idea.Request)); count < 12 || count > 60 {
			failed = append(failed, "length: "+idea.Label)
		}
		for _, other := range ideas[:i] {
			if overlap(idea.Request, other.Request) >= sameIdea {
				failed = append(failed, "paraphrase: "+idea.Label)
			}
		}
	}
	if len(kinds) < 3 {
		failed = append(failed, "kinds")
	}
	if c.People != kinds["dialogue"] {
		failed = append(failed, "dialogue")
	}
	return failed
}

// motionExample is a recorded before-and-after pair: a prompt written to #2112's one-shot rules
// and one written to these.
type motionExample struct {
	motionCase
	Before      string   `json:"before"`
	BeforeFails []string `json:"beforeFails"`
	After       string   `json:"after"`
}

func motionExamples(t *testing.T) []motionExample {
	data, err := os.ReadFile("testdata/motion_examples.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples []motionExample
	if err := json.Unmarshal(data, &examples); err != nil {
		t.Fatal(err)
	}
	return examples
}

func TestCheckMotionScoresExamples(t *testing.T) {
	for _, e := range motionExamples(t) {
		if failed := checkMotion(e.motionCase, e.After); failed != nil {
			t.Errorf("%s after fails %v", e.Name, failed)
		}
		if failed := checkMotion(e.motionCase, e.Before); !slices.Equal(failed, e.BeforeFails) {
			t.Errorf("%s before fails %v, want %v", e.Name, failed, e.BeforeFails)
		}
	}
	keeper := motionExamples(t)[1].motionCase
	before := []motionIdea{
		{Approach: "subtle", nextStep: nextStep{Label: "Lantern Raised Slowly", Request: "The keeper lifts the lantern to his chest and its flame steadies."}},
		{Approach: "expressive", nextStep: nextStep{Label: "Stepping Down the Rocks", Request: "The keeper braces as a wave breaks and steps down the rocks, spray soaking his coat."}},
		{Approach: "camera", nextStep: nextStep{Label: "Crane to the Beam", Request: "The camera cranes up past the keeper until the lighthouse beam fills the frame."}},
	}
	if failed := checkIdeas(keeper, before); !slices.Equal(failed, []string{"unfit: Lantern Raised Slowly", "unfit: Stepping Down the Rocks", "kinds", "dialogue"}) {
		t.Errorf("one-shot ideas fail %v", failed)
	}
	after := []motionIdea{
		{Approach: "dialogue", nextStep: nextStep{Label: "Ship on the Horizon", Request: `The keeper spots a light at sea and shouts over the wind, "She's coming in!" Cut to a close-up as a distant horn answers and he grins, lantern raised high.`}},
		{Approach: "action", nextStep: nextStep{Label: "Rogue Wave", Request: "A wave bursts over the rocks; the keeper staggers, plants a boot and shields the lantern with his body as spray drenches him, tracked in a handheld medium shot."}},
		{Approach: "camera", nextStep: nextStep{Label: "Orbit to the Beam", Request: "The camera orbits the keeper at slow speed from the sea side, then cranes up past the lantern until the lighthouse beam sweeps through the frame overhead, wind roaring."}},
		{Approach: "sequence", nextStep: nextStep{Label: "Lantern Signal", Request: "Wide on the keeper at the rocks' edge; cut to an insert of his thumb flicking the lantern's shutter three times; cut to a far wide of the dark sea as one light blinks back."}},
	}
	if failed := checkIdeas(keeper, after); failed != nil {
		t.Errorf("varied ideas fail %v", failed)
	}
	if kept := motionIdeas(after); len(kept) != 4 {
		t.Errorf("kept %d of the varied ideas", len(kept))
	}
}

// builtin is a writer's built-in instruction.
func builtin(t testing.TB, id string) string {
	t.Helper()
	text, err := library.Instruction(t.Context(), plugin.Services{Enabled: func(string) bool { return false }}, store.Account{}, id)
	if err != nil {
		t.Fatal(err)
	}
	return text
}

// builtinBrief is an animate brief with the writer's built-in instructions.
func builtinBrief(t testing.TB, brief animateBrief) animateBrief {
	brief.scene, brief.direction, brief.continuation = builtin(t, "animate-scene"), builtin(t, "animate-direction"), builtin(t, "animate-continue")
	return brief
}

func TestMotionInstructionFollowsTheModel(t *testing.T) {
	item := store.Media{Kind: "image", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Prompt: "lighthouse keeper at dusk"}
	brief := builtinBrief(t, animateBrief{theme: "Reveal.", seconds: 8, family: h3Family, video: queue.Capabilities{Kind: "video", Audio: true}})
	h3 := brief.instruction("MiniMax H3", item)
	for _, want := range []string{"caption, tags and source prompt", "a small scene with intent", "up to 3 shots", "at least two unless",
		"integrated_multimodal_description:", `"[Shot 2] At 00:03.000, the camera cuts to`, "<d>[English] Tide's turning.</d>",
		"about 16 spoken words", "non_diegetic_music:", "about 250 words", "whip pan", "rack focus"} {
		if !strings.Contains(h3, want) {
			t.Errorf("H3 instruction lacks %q:\n%s", want, h3)
		}
	}
	if strings.Contains(h3, "continuous shot") || strings.Contains(h3, "For the target video") {
		t.Errorf("H3 instruction asks for one shot or its first-frame line:\n%s", h3)
	}
	brief.family, brief.seconds = "ltx2", 4
	ltx := brief.instruction("LTX-2.5", item)
	if !strings.Contains(ltx, "Write one paragraph") || !strings.Contains(ltx, "in double quotes") || !strings.Contains(ltx, "one shot carried by") ||
		strings.Contains(ltx, "integrated_multimodal_description") {
		t.Errorf("LTX instruction:\n%s", ltx)
	}
	brief.video.Audio = false
	if silent := brief.instruction("Silent", item); !strings.Contains(silent, "makes no sound") || strings.Contains(silent, "lip-synced") {
		t.Errorf("silent instruction:\n%s", silent)
	}
	written := animateBrief{family: h3Family}.finish("integrated_multimodal_description: [Shot 1] ...")
	if !strings.HasPrefix(written, h3FirstFrame+"\n\n") || (animateBrief{family: h3Family}).finish(written) != written {
		t.Errorf("H3 prompt lacks one first-frame line:\n%s", written)
	}
	ideas := nextStepsInstruction(item, builtin(t, "motion-ideas"), true)
	for _, want := range []string{`"approach": "dialogue|action|camera|twist|sequence|mood"`, "four different kinds", "at most 50 words", "What it shows: An older man"} {
		if !strings.Contains(ideas, want) {
			t.Errorf("next steps lack %q:\n%s", want, ideas)
		}
	}
	if strings.Contains(ideas, "at most 24 words") {
		t.Errorf("motion ideas are cut to change-sized requests:\n%s", ideas)
	}
}

func TestMotionIdeasKeepFittingKindsInTurn(t *testing.T) {
	idea := func(approach, label, request string) motionIdea {
		return motionIdea{Approach: approach, nextStep: nextStep{Label: label, Request: request}}
	}
	kept := motionIdeas([]motionIdea{
		idea("action", "Rogue Wave", "A wave bursts over the rocks and the keeper staggers, shielding the lantern."),
		idea("action", "Rogue Waves", "A wave bursts over the rocks and the keeper staggers, shielding his lantern."),
		idea("camera", "Beam Sweep", "The beam sweeps across the rocks."),
		idea("camera", "Orbit the Keeper", "The camera orbits the keeper as the beam sweeps overhead."),
		idea("dialogue", "Quiet Night", "The keeper mutters to himself about the weather."),
		idea("dialogue", "Ship Ahoy", `The keeper shouts, "She's coming in!" as a horn answers.`),
		idea("sequence", "Signal", "Wide on the keeper, then an insert of the lantern shutter."),
		idea("sequence", "Signal Back", "Wide on the keeper; cut to the lantern shutter flicking; cut to a light blinking at sea."),
		idea("subtle", "Lantern Lift", "The keeper lifts the lantern."),
	})
	var labels []string
	for _, step := range kept {
		labels = append(labels, step.Label)
	}
	if want := []string{"Ship Ahoy", "Rogue Wave", "Orbit the Keeper", "Signal Back"}; !slices.Equal(labels, want) {
		t.Errorf("motion ideas = %v, want %v", labels, want)
	}
}
