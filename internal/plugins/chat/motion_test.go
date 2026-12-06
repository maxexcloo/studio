package chat

import (
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// motionCase is an image to animate and what its motion prompt must ground in.
type motionCase struct {
	name, caption, prompt string
	seconds               float64
	audio                 bool
	// subject lists words naming the main subject; the prompt must use one.
	subject []string
}

var (
	pastOrFuture = regexp.MustCompile(`\b(was|were|had|did|will|would|going to)\b|\b(he|she|it|they|then)\s+\w+ed\b`)
	cuts         = regexp.MustCompile(`\b(cut to|cuts to|cutting to|smash cut|jump cut|fade to|fades to|dissolves? to|transition to|next shot|scene changes|meanwhile)\b|\[shot [2-9]\]`)
	soundCue     = regexp.MustCompile(`\b(sound|sounds|ambience|ambient|hum|hums|hiss|hisses|crackle|crackles|rustle|rustles|clink|clinks|footsteps|chirp|chirps|roar|roars|murmur|murmurs|creak|creaks|thud|thuds|patter|patters|whir|whirs|sizzle|sizzles|music|says|whispers|rumble|rumbles|buzz|buzzes|drip|drips|clatter|clatters|tick|ticks|echo|echoes|whoosh)\b`)
	filler       = regexp.MustCompile(`\b(stunning|breathtaking|masterpiece|cinematic masterpiece)\b`)
)

// checkMotion names the checks a motion prompt fails: present tense, one shot, the grounded
// subject, a camera behavior, a sound cue only for a model with sound, and its word budget.
func checkMotion(c motionCase, prompt string) []string {
	text := strings.ToLower(prompt)
	var failed []string
	fail := func(check string, bad bool) {
		if bad {
			failed = append(failed, check)
		}
	}
	fail("present tense", pastOrFuture.MatchString(text))
	fail("one shot", cuts.MatchString(text))
	fail("grounded", !slices.ContainsFunc(c.subject, func(word string) bool { return strings.Contains(text, word) }))
	fail("camera", !namesCamera(text))
	fail("sound", c.audio != soundCue.MatchString(text))
	fail("filler", filler.MatchString(text))
	count := len(strings.Fields(prompt))
	fail("length", count < 25 || count > motionWords(c.seconds)*3/2)
	return failed
}

// checkIdeas names the checks a set of motion ideas fails: every approach offered, and no two
// ideas paraphrasing each other.
func checkIdeas(ideas []motionIdea) []string {
	var failed []string
	for _, approach := range motionApproaches {
		if !slices.ContainsFunc(ideas, func(idea motionIdea) bool { return idea.Approach == approach }) {
			failed = append(failed, "no "+approach)
		}
	}
	for i := range ideas {
		for _, other := range ideas[:i] {
			if overlap(ideas[i].Request, other.Request) >= sameIdea {
				failed = append(failed, "paraphrase: "+ideas[i].Label)
			}
		}
	}
	return failed
}

var lighthouse = motionCase{name: "landscape", seconds: 8, audio: true, subject: []string{"keeper", "man"},
	prompt: "lighthouse keeper on a rocky headland at dusk, storm clouds, moody", caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern."}

func TestCheckMotionScoresSamples(t *testing.T) {
	silent := lighthouse
	silent.audio = false
	for _, sample := range []struct {
		c      motionCase
		prompt string
		failed []string
	}{
		{lighthouse, "The keeper in the yellow oilskin stands on the dark rocks as a wave breaks to his left and spray falls back over the stones with a hiss. The camera cranes up slowly from behind his shoulder, past the lantern swinging at his side, until the white lighthouse fills the top of the frame. Its beam sweeps across the wet rocks while the wind roars, and he lifts the lantern toward the sea.", nil},
		{silent, "The keeper in the yellow oilskin stands on the dark rocks as a wave breaks to his left and white spray falls back over the stones. The camera cranes up slowly from behind his shoulder, past the lantern swinging at his side, until the white lighthouse fills the top of the frame and its beam crosses the rocks as he lifts the lantern toward the sea.", nil},
		{lighthouse, "The keeper stands still. He raised his lantern and the waves crashed. Cut to the lighthouse beam sweeping over the rocks while the camera pulls back and the wind roars over the stones and the sea below, as the light fades on the horizon.", []string{"present tense", "one shot"}},
		{lighthouse, "A stunning figure stands on the rocks as the waves break below the lighthouse and spray rises into the dusk air, and the light sweeps over the water while the clouds roll in low and fast over the headland behind.", []string{"grounded", "camera", "sound", "filler"}},
		{silent, "The keeper lifts the lantern.", []string{"camera", "length"}},
	} {
		if failed := checkMotion(sample.c, sample.prompt); !slices.Equal(failed, sample.failed) {
			t.Errorf("checkMotion(%q) = %v, want %v", sample.prompt[:30], failed, sample.failed)
		}
	}
	ideas := []motionIdea{
		{Approach: "subtle", nextStep: nextStep{Label: "Lantern Lift", Request: "The keeper lifts the lantern to his chest and its flame steadies."}},
		{Approach: "expressive", nextStep: nextStep{Label: "Brace the Wave", Request: "The keeper braces as a wave breaks over the rocks and steps back, spray soaking his coat."}},
		{Approach: "camera", nextStep: nextStep{Label: "Crane to the Beam", Request: "The camera cranes up past the keeper until the lighthouse beam fills the frame."}},
	}
	if failed := checkIdeas(ideas); failed != nil {
		t.Errorf("distinct ideas failed %v", failed)
	}
	ideas[2] = motionIdea{Approach: "subtle", nextStep: nextStep{Label: "Raise the Lantern", Request: "The keeper raises the lantern to his chest and its flame steadies."}}
	if failed := checkIdeas(ideas); !slices.Equal(failed, []string{"no camera", "paraphrase: Raise the Lantern"}) {
		t.Errorf("paraphrased ideas failed %v", failed)
	}
}

func TestMotionInstructionGroundsPacesAndSoundsOnlyWithAudio(t *testing.T) {
	item := store.Media{Kind: "image", Caption: lighthouse.caption, Prompt: "lighthouse keeper at dusk"}
	brief := animateBrief{theme: "Motivated Camera Move.", seconds: 8, video: queue.Capabilities{Kind: "video", Audio: true}}
	sounding := brief.instruction("H3", item)
	for _, want := range []string{"its caption below says what it shows", "main subject, the setting and the composition",
		"one continuous shot in the present tense", "only 8 seconds long", "3 connected beats", "finishes within 8 seconds",
		"Name one camera behavior", "sounds the visible action makes", "about 136 words"} {
		if !strings.Contains(sounding, want) {
			t.Errorf("instruction lacks %q:\n%s", want, sounding)
		}
	}
	brief.video.Audio, brief.seconds = false, 4
	silent := brief.instruction("LTX", item)
	if strings.Contains(silent, "makes sound") || !strings.Contains(silent, "makes no sound") || !strings.Contains(silent, "2 connected beats") {
		t.Errorf("silent instruction:\n%s", silent)
	}
	if source := motionSource(item); !strings.Contains(source, `"caption":"An older man`) {
		t.Errorf("source lacks the caption: %s", source)
	}
	ideas := nextStepsInstruction(item, "", true)
	for _, want := range []string{`"approach": "subtle|expressive|camera"`, "one idea of each approach", "What it shows: An older man"} {
		if !strings.Contains(ideas, want) {
			t.Errorf("next steps lack %q:\n%s", want, ideas)
		}
	}
}

func TestMotionIdeasKeepDistinctApproachesInTurn(t *testing.T) {
	idea := func(approach, label, request string) motionIdea {
		return motionIdea{Approach: approach, nextStep: nextStep{Label: label, Request: request}}
	}
	kept := motionIdeas([]motionIdea{
		idea("subtle", "Lantern Lift", "The keeper lifts the lantern to his chest and its flame steadies."),
		idea("subtle", "Raise the Lantern", "The keeper raises the lantern to his chest and the flame steadies."),
		idea("subtle", "Collar Up", "The keeper turns up his collar against the spray."),
		idea("expressive", "Brace the Wave", "The keeper braces as a wave breaks and steps back, spray soaking his coat."),
		idea("camera", "Crane to the Beam", "The camera cranes up past the keeper until the beam fills the frame."),
		idea("camera", "Beam Sweep", "The beam sweeps across the rocks."),
		idea("camera", "Hold on the Keeper", "The camera holds static on the keeper as the rain thickens."),
		idea("dramatic", "Storm", "Lightning strikes the sea."),
	})
	var labels []string
	for _, step := range kept {
		labels = append(labels, step.Label)
	}
	if want := []string{"Lantern Lift", "Brace the Wave", "Crane to the Beam", "Collar Up"}; !slices.Equal(labels, want) {
		t.Errorf("motion ideas = %v, want %v", labels, want)
	}
}
