package suggesting_test

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/llm/suggesting/suggestingtest"
	"github.com/maxexcloo/studio/internal/store/items"
)

func TestMotionIdeasInstructionAsksForScenes(t *testing.T) {
	t.Parallel()
	item := items.Media{Kind: "image", Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.", Prompt: "lighthouse keeper at dusk"}
	ideas := suggesting.Menu{Item: item, Motion: &suggesting.Motion{Seconds: 5}, Context: "Dream project: stormy coast"}.Instruction(true)
	for _, want := range []string{"name 18 ideas for a 5 second video clip", `"beats": up to 3 in time order`, "an adult or an animal who belongs there", "the picture's own register", "one continuous take", "What it shows: An older man", "Dream project: stormy coast", "attached finished image"} {
		if !strings.Contains(ideas, want) {
			t.Errorf("next steps lack %q:\n%s", want, ideas)
		}
	}
	clip := suggesting.Menu{Item: items.Media{Kind: "video", Prompt: "lighthouse keeper at dusk"}, Mode: rewriting.ActionAnimate, Motion: &suggesting.Motion{Seconds: 5, Extends: true}}.Instruction(true)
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
	labels := func(ask *suggesting.Motion, ideas []suggesting.MotionIdea) []string {
		kept := ask.Keep(ideas)
		out := []string{}
		for _, step := range kept {
			out = append(out, step.Label)
		}
		return out
	}
	if ask := (suggesting.Menu{Motion: &suggesting.Motion{Seconds: 5, Clips: []string{"A gull lands on the lantern."}}}.Instruction(true)); strings.Contains(ask, "A gull lands") {
		t.Errorf("the writer is shown an earlier clip, which it copies:\n%s", ask)
	}
	all := labels(&suggesting.Motion{Seconds: 5}, suggestingtest.Keeper)
	if len(all) != suggesting.MotionShown {
		t.Fatalf("kept %v of six ideas of different kinds", all)
	}
	kept := (&suggesting.Motion{Seconds: 5}).Keep(suggestingtest.Keeper)
	if want := "A gust snuffs the lantern and the rocks go dark. The keeper crouches behind a boulder and strikes a match. The flame flares up and shows the tide around his boots. The camera pushes in on the match."; kept[0].Request != want {
		t.Errorf("request = %q, want its beats in order and then its camera", kept[0].Request)
	}
	hat, gull := suggestingtest.Keeper[4], []string{"A gull lands on the lantern.", "The keeper swats at it and slips."}
	const pans = "The camera pans after it."
	for name, c := range map[string]struct {
		ask  suggesting.Motion
		idea suggesting.MotionIdea
		kept bool
	}{
		"two events":          {suggesting.Motion{}, suggesting.MotionIdea{Label: "Gull", Beats: gull, Camera: pans}, true},
		"one beat":            {suggesting.Motion{}, suggesting.MotionIdea{Label: "Wave", Beats: []string{"A wave soaks him."}, Camera: pans}, true},
		"camera only":         {suggesting.Motion{}, suggesting.MotionIdea{Label: "Push In", Beats: []string{"The camera pushes in on him.", "The view tilts up to the beam."}, Camera: pans}, false},
		"no beat":             {suggesting.Motion{}, suggesting.MotionIdea{Label: "Wave", Beats: []string{" "}, Camera: pans}, false},
		"crammed":             {suggesting.Motion{}, suggesting.MotionIdea{Label: "Gull", Beats: append([]string{"Rain falls.", "Thunder cracks."}, gull...), Camera: pans}, false},
		"longer clip":         {suggesting.Motion{Seconds: 10}, suggesting.MotionIdea{Label: "Gull", Beats: append([]string{"Rain falls.", "Thunder cracks."}, gull...), Camera: pans}, true},
		"no camera":           {suggesting.Motion{}, suggesting.MotionIdea{Label: "Gull", Beats: gull}, false},
		"plain camera":        {suggesting.Motion{}, suggesting.MotionIdea{Label: "Gull", Beats: gull, Camera: "The camera follows him."}, true},
		"slow":                {suggesting.Motion{}, suggesting.MotionIdea{Label: "Gull", Beats: gull, Camera: "The camera slowly pans."}, true},
		"only standing":       {suggesting.Motion{}, suggesting.MotionIdea{Label: "Lookout", Beats: []string{"The keeper stands at the rail.", "He turns to the sea and smiles."}, Camera: pans}, true},
		"one event, one look": {suggesting.Motion{}, suggesting.MotionIdea{Label: "Lookout", Beats: []string{"A wave smashes the rail.", "He looks up, surprised."}, Camera: pans}, true},
		"a look with events":  {suggesting.Motion{}, suggesting.MotionIdea{Label: "Crank", Beats: []string{"He turns the crank and the lamp flares.", "He looks up as the shutters slam open."}, Camera: pans}, true},
		"smiles at us":        {suggesting.Motion{}, suggesting.MotionIdea{Label: "Gull", Beats: []string{gull[0], "The keeper swats at it and smiles at the camera."}, Camera: pans}, true},
		"vlog to us":          {suggesting.Motion{}, suggesting.MotionIdea{Label: "Tour", Beats: []string{"He climbs the stairs, looks at the camera and says, \"Mind the gull.\"", "He throws the shutters open."}, Camera: pans}, true},
		"speech, no sound":    {suggesting.Motion{Silent: true}, suggestingtest.Keeper[2], false},
		"shown before":        {suggesting.Motion{Shown: []suggesting.Step{hat.Step()}}, suggesting.MotionIdea{Label: "Lost Cap", Beats: hat.Beats, Camera: hat.Camera}, false},
		"same label":          {suggesting.Motion{Shown: []suggesting.Step{{Label: "gull", Request: "A dog barks."}}}, suggesting.MotionIdea{Label: "Gull", Beats: gull, Camera: pans}, false},
		"made before":         {suggesting.Motion{Clips: []string{strings.Join(hat.Beats, " ")}}, hat, false},
	} {
		if c.ask.Seconds == 0 {
			c.ask.Seconds = 5
		}
		if got := len(labels(&c.ask, []suggesting.MotionIdea{c.idea})) == 1; got != c.kept {
			t.Errorf("%s: kept %v, want %v", name, got, c.kept)
		}
	}
	twin := suggestingtest.Keeper[0]
	twin.Label, twin.Camera = "Dark Rocks", pans
	if got := labels(&suggesting.Motion{Seconds: 5}, []suggesting.MotionIdea{suggestingtest.Keeper[0], twin}); len(got) != 1 {
		t.Errorf("kept a rewording: %v", got)
	}
}

// Every menu of an item starts alike, so a provider's cache holds that part from one to the next.
func TestMenusShareTheirStart(t *testing.T) {
	t.Parallel()
	item := items.Media{Kind: "image", Model: "m", Caption: "a keeper"}
	start := suggesting.Menu{Item: item, Mode: rewriting.ActionEdit, Context: "Source chat: Talk"}.Instruction(true)
	end := strings.Index(start, "Source chat: Talk") + len("Source chat: Talk")
	for _, other := range []string{
		suggesting.Menu{Item: item, Mode: rewriting.ActionRecreate, Context: "Source chat: Talk"}.Instruction(true),
		suggesting.Menu{Item: item, Mode: rewriting.ActionAnimate, Motion: &suggesting.Motion{Seconds: 5}, Context: "Source chat: Talk"}.Instruction(true),
	} {
		if !strings.HasPrefix(other, start[:end]) {
			t.Errorf("a menu starts differently:\n%s", other)
		}
	}
}
