package assistant

import (
	"context"
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/wording"
)

// motionCase is an image to animate with sound, and what its motion prompt must ground in.
type motionCase struct {
	Name    string    `json:"name"`
	Caption string    `json:"caption"`
	Prompt  string    `json:"prompt"`
	Format  h3.Format `json:"format"`
	Theme   string    `json:"theme"`
	Seconds float64   `json:"seconds"`
	People  bool      `json:"people"`
	Subject []string  `json:"subject"`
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
func spoken(format h3.Format, prompt string) []string {
	var lines []string
	if format == h3.Sections {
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

// cameraMoves are the camera moves a camera idea must name.
var cameraMoves = []string{"push in", "push-in", "pushes in", "pushing in", "dolly", "dollies", "dollying",
	"pull back", "pull-back", "pulls back", "pulling back", "pull out", "pulls out", "pulling out",
	"pan", "pans", "panning", "tilt", "tilts", "tilting", "tracking", "tracks", "truck", "trucks", "trucking",
	"arc", "arcs", "arcing", "orbit", "orbits", "orbiting", "crane", "cranes", "craning", "handheld",
	"rack focus", "racks focus", "racking focus", "zoom", "zooms", "zooming",
	"wide reveal", "reveal", "reveals", "gliding", "sweeping"}

// names reports whether text says one of terms as whole words.
func names(text string, terms []string) bool {
	text = " " + strings.Join(wording.Words(text), " ") + " "
	return slices.ContainsFunc(terms, func(term string) bool {
		return strings.Contains(text, " "+strings.Join(wording.Words(term), " ")+" ")
	})
}

// h3Shots checks H3's sections and shot markers, and counts the shots.
func h3Shots(c motionCase, prompt string, fail func(string, bool)) int {
	fail("first frame", !strings.HasPrefix(prompt, h3.FirstFrame+"\n\n"))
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
	sectioned := c.Format == h3.Sections
	fail("grounded", !slices.ContainsFunc(c.Subject, func(word string) bool { return strings.Contains(text, word) }))
	fail("camera", !names(text, cameraMoves) && !strings.Contains(text, "static"))
	shots := 1
	if sectioned {
		shots = h3Shots(c, prompt, fail)
	} else {
		shots += len(proseCut.FindAllString(text, -1))
	}
	fail("too many shots", shots > motion.Shots(c.Seconds))
	lines := spoken(c.Format, prompt)
	fail("no dialogue", len(lines) == 0 && c.People && c.Theme == "animate:dialogue")
	fail("dialogue without a speaker", len(lines) > 0 && !c.People)
	fail("dialogue format", sectioned && saysQuote.MatchString(prompt))
	speech := 0
	for _, line := range lines {
		speech += len(strings.Fields(line))
	}
	fail("too much speech", speech > motion.Speech(c.Seconds)*3/2)
	fail("sound", !sectioned && !soundCue.MatchString(text))
	fail("filler", filler.MatchString(text))
	fail("idle", idle.MatchString(text))
	count, budget := len(strings.Fields(prompt)), motion.Words(c.Seconds, sectioned)
	fail("length", count < budget/3 || count > budget*3/2)
	return failed
}

// checkIdeas names the rules a set of motion ideas breaks: no dialogue where nobody could speak, complete
// directions, and no two ideas paraphrasing each other.
func checkIdeas(c motionCase, ideas []motionIdea) []string {
	var failed []string
	for i, idea := range ideas {
		request := idea.step().Request
		if !idea.fits(!c.People) {
			failed = append(failed, "unfit: "+idea.Label)
			continue
		}
		if count := len(strings.Fields(request)); count < 20 || count > 100 {
			failed = append(failed, "length: "+idea.Label)
		}
		for _, other := range ideas[:i] {
			if Overlap(request, other.step().Request, nil) >= sameIdea {
				failed = append(failed, "paraphrase: "+idea.Label)
			}
		}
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
		{Label: "Lantern Raised Slowly", Beats: []string{"The keeper lifts the lantern to his chest and its flame steadies."}},
		{Label: "Stepping Down the Rocks", Beats: []string{"The keeper braces as a wave breaks and steps down the rocks, spray soaking his yellow coat to the hem."}, Camera: "The camera follows him."},
	}
	if failed := checkIdeas(keeper, before); !slices.Equal(failed, []string{"unfit: Lantern Raised Slowly"}) {
		t.Errorf("an idea without a camera, and one of a single beat, fail %v", failed)
	}
	if failed := checkIdeas(keeper, keeperIdeas); failed != nil {
		t.Errorf("varied ideas fail %v", failed)
	}
}

// keeperIdeas are six ideas for a lighthouse keeper's picture, as a writer should
// return them.
var keeperIdeas = []motionIdea{
	{Label: "Lantern Blown Out", Beats: []string{"A gust snuffs the lantern and the rocks go dark.", "The keeper crouches behind a boulder and strikes a match.", "The flame flares up and shows the tide around his boots."}, Camera: "The camera pushes in on the match"},
	{Label: "Bucket Down the Stairs", Beats: []string{"His elbow knocks a bucket from the wall.", "It clatters down the steps, spilling fish.", "Gulls dive in and strip the stairs bare."}, Camera: "The camera tilts down after the bucket."},
	{Label: "Late Relief", Beats: []string{"A woman in oilskins climbs up and says, \"You owe me a night's sleep.\"", "He hands her the lantern and says, \"Then don't drop it.\""}, Camera: "The camera arcs around them."},
	{Label: "Up the Tower", Beats: []string{"The keeper runs for the tower door.", "He takes the spiral stairs two at a time.", "He throws the shutters open on the storm."}, Camera: "The camera follows close behind him."},
	{Label: "Runaway Cap", Beats: []string{"The wind whips the cap off his head.", "He scrambles down the slope after it.", "He stamps on its brim just short of the surf."}, Camera: "The camera tracks beside his boots."},
	{Label: "Ship in the Fog", Beats: []string{"Fog swallows the rocks and the beam cuts through it.", "A tall ship looms out of it, sails torn.", "He runs for the bell and swings it hard."}, Camera: "The camera cranes up past the tower."},
}

func TestMotionIdeasInstructionAsksForScenes(t *testing.T) {
	t.Parallel()
	item := items.Media{Kind: "image", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Prompt: "lighthouse keeper at dusk"}
	ideas := nextStepsInstruction(item, "", &motionAsk{seconds: 5}, true, "Dream project: stormy coast")
	for _, want := range []string{"name 18 ideas for a 5 second video clip", `"beats": up to 3 in time order`, "an adult or an animal who belongs there", "the picture's own register", "one continuous take", "What it shows: An older man", "Dream project: stormy coast", "attached finished image"} {
		if !strings.Contains(ideas, want) {
			t.Errorf("next steps lack %q:\n%s", want, ideas)
		}
	}
	clip := nextStepsInstruction(items.Media{Kind: "video", Prompt: "lighthouse keeper at dusk"}, rewriting.ActionAnimate, &motionAsk{seconds: 5, extends: true}, true, "")
	for _, want := range []string{"The attached picture is the frame it ends on", "carries on from this one's last frame, without repeating"} {
		if !strings.Contains(clip, want) {
			t.Errorf("a clip's next steps lack %q:\n%s", want, clip)
		}
	}
	if strings.Contains(clip, "first frame") {
		t.Errorf("a clip is taken for an image:\n%s", clip)
	}
	if strings.Contains(ideas, "14 to 35 words") {
		t.Errorf("motion ideas are cut to change-sized requests:\n%s", ideas)
	}
}

// A menu keeps every idea that works as a clip and repeats no other, a quiet one of a single beat as much
// as a wild one of three.
func TestMotionIdeasKeepDistinctOnesQuietOrWild(t *testing.T) {
	t.Parallel()
	labels := func(ask *motionAsk, ideas []motionIdea) []string {
		kept := ask.keep(ideas)
		out := []string{}
		for _, step := range kept {
			out = append(out, step.Label)
		}
		return out
	}
	if ask := (&motionAsk{seconds: 5, clips: []string{"A gull lands on the lantern."}}).instruction(); strings.Contains(ask, "A gull lands") {
		t.Errorf("the writer is shown an earlier clip, which it copies:\n%s", ask)
	}
	all := labels(&motionAsk{seconds: 5}, keeperIdeas)
	if len(all) != motionIdeasCount {
		t.Fatalf("kept %v of six ideas of different kinds", all)
	}
	kept := (&motionAsk{seconds: 5}).keep(keeperIdeas)
	if want := "A gust snuffs the lantern and the rocks go dark. The keeper crouches behind a boulder and strikes a match. The flame flares up and shows the tide around his boots. The camera pushes in on the match."; kept[0].Request != want {
		t.Errorf("request = %q, want its beats in order and then its camera", kept[0].Request)
	}
	hat, gull := keeperIdeas[4], []string{"A gull lands on the lantern.", "The keeper swats at it and slips."}
	const pans = "The camera pans after it."
	for name, c := range map[string]struct {
		ask  motionAsk
		idea motionIdea
		kept bool
	}{
		"two events":          {motionAsk{}, motionIdea{Label: "Gull", Beats: gull, Camera: pans}, true},
		"one beat":            {motionAsk{}, motionIdea{Label: "Wave", Beats: []string{"A wave soaks him."}, Camera: pans}, true},
		"camera only":         {motionAsk{}, motionIdea{Label: "Push In", Beats: []string{"The camera pushes in on him.", "The view tilts up to the beam."}, Camera: pans}, false},
		"no beat":             {motionAsk{}, motionIdea{Label: "Wave", Beats: []string{" "}, Camera: pans}, false},
		"crammed":             {motionAsk{}, motionIdea{Label: "Gull", Beats: append([]string{"Rain falls.", "Thunder cracks."}, gull...), Camera: pans}, false},
		"longer clip":         {motionAsk{seconds: 10}, motionIdea{Label: "Gull", Beats: append([]string{"Rain falls.", "Thunder cracks."}, gull...), Camera: pans}, true},
		"no camera":           {motionAsk{}, motionIdea{Label: "Gull", Beats: gull}, false},
		"plain camera":        {motionAsk{}, motionIdea{Label: "Gull", Beats: gull, Camera: "The camera follows him."}, true},
		"slow":                {motionAsk{}, motionIdea{Label: "Gull", Beats: gull, Camera: "The camera slowly pans."}, true},
		"only standing":       {motionAsk{}, motionIdea{Label: "Lookout", Beats: []string{"The keeper stands at the rail.", "He turns to the sea and smiles."}, Camera: pans}, true},
		"one event, one look": {motionAsk{}, motionIdea{Label: "Lookout", Beats: []string{"A wave smashes the rail.", "He looks up, surprised."}, Camera: pans}, true},
		"a look with events":  {motionAsk{}, motionIdea{Label: "Crank", Beats: []string{"He turns the crank and the lamp flares.", "He looks up as the shutters slam open."}, Camera: pans}, true},
		"smiles at us":        {motionAsk{}, motionIdea{Label: "Gull", Beats: []string{gull[0], "The keeper swats at it and smiles at the camera."}, Camera: pans}, true},
		"vlog to us":          {motionAsk{}, motionIdea{Label: "Tour", Beats: []string{"He climbs the stairs, looks at the camera and says, \"Mind the gull.\"", "He throws the shutters open."}, Camera: pans}, true},
		"speech, no sound":    {motionAsk{silent: true}, keeperIdeas[2], false},
		"shown before":        {motionAsk{shown: []NextStep{hat.step()}}, motionIdea{Label: "Lost Cap", Beats: hat.Beats, Camera: hat.Camera}, false},
		"same label":          {motionAsk{shown: []NextStep{{Label: "gull", Request: "A dog barks."}}}, motionIdea{Label: "Gull", Beats: gull, Camera: pans}, false},
		"made before":         {motionAsk{clips: []string{strings.Join(hat.Beats, " ")}}, hat, false},
	} {
		if c.ask.seconds == 0 {
			c.ask.seconds = 5
		}
		if got := len(labels(&c.ask, []motionIdea{c.idea})) == 1; got != c.kept {
			t.Errorf("%s: kept %v, want %v", name, got, c.kept)
		}
	}
	twin := keeperIdeas[0]
	twin.Label, twin.Camera = "Dark Rocks", pans
	if got := labels(&motionAsk{seconds: 5}, []motionIdea{keeperIdeas[0], twin}); len(got) != 1 {
		t.Errorf("kept a rewording: %v", got)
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
		"enough at once":    {[]string{reply(keeperIdeas...)}, 6},
		"topped up":         {[]string{reply(keeperIdeas[:2]...), reply(keeperIdeas[2:]...)}, 6},
		"a failed second":   {[]string{reply(keeperIdeas[:2]...), "Sorry, that is all."}, 2},
		"still a short set": {[]string{reply(keeperIdeas[0]), reply(keeperIdeas[0])}, 1},
	} {
		s, a, _ := replying(t)
		asked := 0
		s.Assistant = &choosing.Assistant{Model: "cloud/talker", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked++
			if last := messages[len(messages)-1].Content; asked == 2 && !strings.Contains(last, " beats each.") {
				t.Errorf("%s: asked again with %q", name, last)
			}
			return c.replies[asked-1], nil
		}}
		key := savedKey{account: a.ID, media: 7, mode: rewriting.ActionAnimate}
		draft, err := s.writeNextSteps(t.Context(), a, items.Media{ID: 7, Kind: "image", Prompt: "a keeper"}, key, 0, "", true)
		if err != nil || len(draft.Motion) != c.want || asked != len(c.replies) {
			t.Errorf("%s: %d ideas after %d asks, %v; want %d after %d", name, len(draft.Motion), asked, err, c.want, len(c.replies))
		}
		if shown := s.saved.ideas(savedKey{account: a.ID, media: 8}); len(shown) != c.want {
			t.Errorf("%s: another picture avoids %d ideas, want %d", name, len(shown), c.want)
		}
	}
}
