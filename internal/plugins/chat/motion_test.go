package chat

import (
	"context"
	"encoding/json"
	"math/rand/v2"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/radiance"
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
	if family == motion.H3Family {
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
	fail("first frame", !strings.HasPrefix(prompt, motion.H3FirstFrame+"\n\n"))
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

// checkMotion names the rules a motion prompt breaks: grounding, camera language, shot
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
	h3 := c.Family == motion.H3Family
	fail("grounded", !slices.ContainsFunc(c.Subject, func(word string) bool { return strings.Contains(text, word) }))
	fail("camera", !names(text, cameraMoves) && !strings.Contains(text, "static"))
	shots := 1
	if h3 {
		shots = h3Shots(c, prompt, fail)
	} else {
		shots += len(proseCut.FindAllString(text, -1))
	}
	fail("too many shots", shots > motion.Shots(c.Seconds))
	lines := spoken(c.Family, prompt)
	fail("no dialogue", len(lines) == 0 && c.People && c.Theme == "animate:dialogue")
	fail("dialogue without a speaker", len(lines) > 0 && !c.People)
	fail("dialogue format", h3 && saysQuote.MatchString(prompt))
	speech := 0
	for _, line := range lines {
		speech += len(strings.Fields(line))
	}
	fail("too much speech", speech > motion.Speech(c.Seconds)*3/2)
	fail("sound", !h3 && !soundCue.MatchString(text))
	fail("filler", filler.MatchString(text))
	fail("idle", idle.MatchString(text))
	count, budget := len(strings.Fields(prompt)), motion.Words(c.Seconds, h3)
	fail("length", count < budget/3 || count > budget*3/2)
	return failed
}

// checkIdeas names the rules a set of motion ideas breaks: at least three kinds, each idea doing
// what its kind promises, no dialogue where nobody could speak, several events in each, complete
// directions, and no two ideas paraphrasing each other.
func checkIdeas(c motionCase, ideas []motionIdea) []string {
	var failed []string
	kinds := map[string]bool{}
	for i, idea := range ideas {
		approach := strings.ToLower(idea.Approach)
		request := idea.step().Request
		if !fitsApproach(approach, request) {
			failed = append(failed, "unfit: "+idea.Label)
			continue
		}
		kinds[approach] = true
		if idea.events() < 2 {
			failed = append(failed, "one beat: "+idea.Label)
		}
		if count := len(strings.Fields(request)); count < 20 || count > 100 {
			failed = append(failed, "length: "+idea.Label)
		}
		for _, other := range ideas[:i] {
			if overlap(request, other.step().Request, nil) >= sameIdea {
				failed = append(failed, "paraphrase: "+idea.Label)
			}
		}
	}
	if len(kinds) < 3 {
		failed = append(failed, "kinds")
	}
	if kinds["dialogue"] && !c.People {
		failed = append(failed, "dialogue")
	}
	return failed
}

// motionExample is a recorded before-and-after pair: a prompt written to one-shot rules and one
// written to these.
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
	t.Parallel()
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
		{Approach: "subtle", Label: "Lantern Raised Slowly", Beats: []string{"The keeper lifts the lantern to his chest and its flame steadies."}},
		{Approach: "action", Label: "Stepping Down the Rocks", Beats: []string{"The keeper braces as a wave breaks and steps down the rocks, spray soaking his yellow coat to the hem."}},
	}
	if failed := checkIdeas(keeper, before); !slices.Equal(failed, []string{"unfit: Lantern Raised Slowly", "one beat: Stepping Down the Rocks", "kinds"}) {
		t.Errorf("one-beat ideas fail %v", failed)
	}
	if failed := checkIdeas(keeper, keeperIdeas); failed != nil {
		t.Errorf("varied ideas fail %v", failed)
	}
}

// keeperIdeas are six ideas for a lighthouse keeper's picture, as a writer should return them.
var keeperIdeas = []motionIdea{
	{Approach: "twist", Label: "Lantern Blown Out", Beats: []string{"A gust snuffs the lantern and the rocks go dark.", "The keeper crouches behind a boulder and strikes a match.", "The flame flares up and shows the tide around his boots."}, Camera: "The camera pushes in on the match"},
	{Approach: "chase", Label: "Runaway Cap", Beats: []string{"The wind whips the cap off his head.", "He scrambles down the slope after it.", "He stamps on its brim just short of the surf."}, Camera: "The camera tracks beside his boots."},
	{Approach: "action", Label: "Rope Over the Rocks", Beats: []string{"The keeper flings a coil of rope out to a drifting dinghy.", "He leans back and hauls it through the breakers."}, Camera: "The camera arcs around him as he pulls."},
	{Approach: "arrival", Label: "Seal on the Step", Beats: []string{"A seal heaves itself out of the foam.", "It barks and shuffles at him until he backs up to the door."}, Camera: "The camera pulls back with him."},
	{Approach: "chain", Label: "Bucket Down the Stairs", Beats: []string{"His elbow knocks a bucket from the wall.", "It clatters down the steps, spilling fish.", "Gulls dive in and strip the stairs bare."}, Camera: "The camera tilts down after the bucket."},
	{Approach: "reveal", Label: "Ship in the Fog", Beats: []string{"The beam swings around and cuts through the fog.", "A tall ship looms out of it, sails torn.", "He runs for the bell and swings it hard."}, Camera: "The camera cranes up past the tower."},
}

func TestMotionIdeasInstructionAsksForKinds(t *testing.T) {
	t.Parallel()
	item := store.Media{Kind: "image", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Notes: "Keep the fog thick.", Prompt: "lighthouse keeper at dusk"}
	ideas := nextStepsInstruction(item, "", &motionAsk{kinds: motionKinds[:motionIdeasCount], seconds: 5}, true, "Dream project: stormy coast")
	for _, want := range []string{"suggest 6 ideas for a 5 second video clip", `"beats": 2 or 3 in time order`, `- "arrival": `, "one continuous take", "What it shows: An older man", "Notes: Keep the fog thick.", "Dream project: stormy coast", "attached finished image"} {
		if !strings.Contains(ideas, want) {
			t.Errorf("next steps lack %q:\n%s", want, ideas)
		}
	}
	if strings.Contains(ideas, "14 to 35 words") {
		t.Errorf("motion ideas are cut to change-sized requests:\n%s", ideas)
	}
}

func TestMotionIdeasKeepLivelyDistinctOnes(t *testing.T) {
	t.Parallel()
	labels := func(ask *motionAsk, ideas []motionIdea) []string {
		kept, _ := ask.keep(ideas)
		out := []string{}
		for _, step := range kept {
			out = append(out, step.Label)
		}
		return out
	}
	all := labels(&motionAsk{seconds: 5}, keeperIdeas)
	if len(all) != motionIdeasCount {
		t.Fatalf("kept %v of six ideas of different kinds", all)
	}
	kept, _ := (&motionAsk{seconds: 5}).keep(keeperIdeas)
	if want := "A gust snuffs the lantern and the rocks go dark. The keeper crouches behind a boulder and strikes a match. The flame flares up and shows the tide around his boots. The camera pushes in on the match."; kept[0].Request != want {
		t.Errorf("request = %q, want its beats in order and then its camera", kept[0].Request)
	}
	hat, gull := keeperIdeas[1], []string{"A gull lands on the lantern.", "The keeper swats at it and slips."}
	for name, c := range map[string]struct {
		ask  motionAsk
		idea motionIdea
		kept bool
	}{
		"two events":         {motionAsk{}, motionIdea{Approach: "twist", Label: "Gull", Beats: gull}, true},
		"one beat":           {motionAsk{}, motionIdea{Approach: "action", Label: "Wave", Beats: []string{"A wave soaks him."}}, false},
		"camera only":        {motionAsk{}, motionIdea{Approach: "camera", Label: "Push In", Beats: []string{"The camera pushes in on him.", "The view tilts up to the beam."}}, false},
		"one beat, reworded": {motionAsk{}, motionIdea{Approach: "action", Label: "Wave", Beats: []string{"A tall wave soaks the keeper.", "The tall wave soaks the keeper."}}, false},
		"crammed":            {motionAsk{}, motionIdea{Approach: "twist", Label: "Gull", Beats: append([]string{"Rain falls.", "Thunder cracks."}, gull...)}, false},
		"longer clip":        {motionAsk{seconds: 10}, motionIdea{Approach: "twist", Label: "Gull", Beats: append([]string{"Rain falls.", "Thunder cracks."}, gull...)}, true},
		"unknown kind":       {motionAsk{}, motionIdea{Approach: "moment", Label: "Gull", Beats: gull}, false},
		"no spoken line":     {motionAsk{}, motionIdea{Approach: "dialogue", Label: "Gull", Beats: gull}, false},
		"shown before":       {motionAsk{shown: []nextStep{hat.step()}}, motionIdea{Approach: "action", Label: "Lost Cap", Beats: hat.Beats, Camera: hat.Camera}, false},
		"same label":         {motionAsk{shown: []nextStep{{Label: "gull", Request: "A dog barks."}}}, motionIdea{Approach: "twist", Label: "Gull", Beats: gull}, false},
		"made before":        {motionAsk{clips: []string{strings.Join(hat.Beats, " ")}}, hat, false},
	} {
		if c.ask.seconds == 0 {
			c.ask.seconds = 5
		}
		if got := len(labels(&c.ask, []motionIdea{c.idea})) == 1; got != c.kept {
			t.Errorf("%s: kept %v, want %v", name, got, c.kept)
		}
	}
	twin := keeperIdeas[0]
	twin.Approach = "action"
	if got := labels(&motionAsk{seconds: 5}, []motionIdea{keeperIdeas[0], twin}); len(got) != 1 {
		t.Errorf("kept a rewording: %v", got)
	}
}

func TestDrawnKindsHoldSurprisesAndVary(t *testing.T) {
	t.Parallel()
	drawn := map[string]bool{}
	for seed := range uint64(50) {
		kinds, surprising := drawKinds(rand.New(rand.NewPCG(seed, 1))), 0
		for _, kind := range kinds {
			drawn[kind.id] = true
			if kind.surprise {
				surprising++
			}
		}
		if ids := kindIDs(kinds); len(ids) != motionIdeasCount || surprising < surprises || len(slices.Compact(slices.Sorted(slices.Values(ids)))) != len(ids) {
			t.Fatalf("drew %v", ids)
		}
	}
	if len(drawn) != len(motionKinds) {
		t.Errorf("only ever drew %v", drawn)
	}
}

// A reply short of usable ideas is asked for more once, keeping those it had.
func TestMotionIdeasAskOnceMoreWhenTooFewAreLeft(t *testing.T) {
	t.Parallel()
	reply := func(ideas ...motionIdea) string {
		data, _ := json.Marshal(map[string]any{"motion": ideas})
		return string(data)
	}
	for name, c := range map[string]struct {
		replies []string
		want    int
	}{
		"enough at once":    {[]string{reply(keeperIdeas[:4]...)}, 4},
		"topped up":         {[]string{reply(keeperIdeas[:2]...), reply(keeperIdeas[2:]...)}, 6},
		"a failed second":   {[]string{reply(keeperIdeas[:2]...), "Sorry, that is all."}, 2},
		"still a short set": {[]string{reply(keeperIdeas[0]), reply(keeperIdeas[0])}, 1},
	} {
		s, a, _ := replying(t)
		asked := 0
		s.Assistant = &radiance.Assistant{Model: "cloud/talker", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked++
			if last := messages[len(messages)-1].Content; asked == 2 && !strings.Contains(last, "different kind from: ") {
				t.Errorf("%s: asked again with %q", name, last)
			}
			return c.replies[asked-1], nil
		}}
		key := savedKey{account: a.ID, media: 7, mode: actionAnimate}
		draft, err := s.writeNextSteps(t.Context(), a, store.Media{ID: 7, Kind: "image", Prompt: "a keeper"}, key, 0, "", true)
		if err != nil || len(draft.Motion) != c.want || asked != len(c.replies) {
			t.Errorf("%s: %d ideas after %d asks, %v; want %d after %d", name, len(draft.Motion), asked, err, c.want, len(c.replies))
		}
		if shown := s.saved.ideas(savedKey{account: a.ID, media: 8}); len(shown) != c.want {
			t.Errorf("%s: another picture avoids %d ideas, want %d", name, len(shown), c.want)
		}
	}
}
