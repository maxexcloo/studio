package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/radiance"
)

// style is the shared look a series of prompts in one chat keeps.
const style = " Candid photograph, natural light, shallow depth of field, soft film grain, muted colors, eye level."

// series is a first reply's prompts: one look, a new scene each.
var series = []string{
	"A lighthouse keeper in a wool sweater climbs the spiral stairs at dawn, a brass lantern in one hand and a thermos in the other." + style,
	"A girl on a red bicycle races along a seawall as spray from a breaking wave arcs over the railing behind her." + style,
	"An old fisherman mends an orange net on an upturned dinghy, gulls waiting on the harbor wall beside him." + style,
	"A baker slides a tray of cinnamon rolls into a stone oven while flour drifts through the morning light from a small window." + style,
	"Two friends share a paper cone of hot chips on a pier bench, wind tugging at their scarves and hair." + style,
	"A violinist practices on a rooftop among potted tomatoes, laundry lines and chimneys behind her." + style,
	"A mechanic in grease-stained overalls laughs while wiping his hands beside a vintage blue scooter in a narrow garage." + style,
	"A woman reads a paperback in a laundromat, folded towels stacked beside her and a dryer tumbling colors behind." + style,
	"A boy kneels in a tide pool, holding up a small crab to the sun with both hands and wide eyes." + style,
	"A florist arranges sunflowers in a bucket outside her shop as a tram passes in the blurred street behind." + style,
	"A chess player in a park frowns at the board, chin on fist, pigeons gathered around the stone table." + style,
	"A potter shapes a tall vase on a wheel, wet clay running between her fingers in a cluttered studio." + style,
}

// reworded are later prompts anchored on the series: the same scene with a word or two changed.
var reworded = []string{
	"A lighthouse keeper in a wool sweater climbs the spiral stairs at dusk, a brass lantern in one hand and a mug in the other." + style,
	"A girl on a blue bicycle races along a seawall as spray from a crashing wave arcs over the railing behind her." + style,
	"An old fisherman mends a green net on an upturned rowboat, gulls waiting on the harbor wall beside him." + style,
	"A baker slides a tray of croissants into a stone oven while flour drifts through the morning light from a small window." + style,
	"Two friends share a paper cone of hot chips on a pier bench at night, wind tugging at their scarves and hair." + style,
	"A violinist practices on a rooftop among potted herbs, laundry lines and chimneys behind him." + style,
}

// generate is a generate call queuing prompts.
func generate(prompts ...string) radiance.ChatCall {
	args, _ := json.Marshal(map[string][]string{"prompts": prompts})
	return radiance.ChatCall{Function: radiance.ChatFunction{Name: "generate", Arguments: string(args)}}
}

// A new scene in a shared look passes, a light rewording of an earlier scene doesn't, and the
// measure separates the two with room on either side.
func TestRepeatsTellsRewordingsFromNewScenes(t *testing.T) {
	t.Parallel()
	// Whole prompts, and once a thread has a look, their scene words alone.
	for _, c := range []struct {
		ignore    map[string]bool
		threshold float64
	}{{nil, samePrompt}, {shared(series), sameScene}} {
		highest := 0.0
		for i, a := range series {
			for _, b := range series[i+1:] {
				highest = max(highest, assistant.Overlap(a, b, c.ignore))
			}
		}
		lowest := 1.0
		for i, b := range reworded {
			lowest = min(lowest, assistant.Overlap(series[i], b, c.ignore))
		}
		t.Logf("ignoring %d words, new scenes overlap at most %.2f; rewordings at least %.2f; threshold %.2f", len(c.ignore), highest, lowest, c.threshold)
		if highest >= c.threshold || lowest < c.threshold {
			t.Errorf("threshold %.2f doesn't separate new scenes (up to %.2f) from rewordings (from %.2f)", c.threshold, highest, lowest)
		}
	}
	earlier := []radiance.ChatCall{generate(series...)}
	if got := repeats("", earlierPrompts(earlier), generate(reworded[0], "A night ferry crosses a calm bay under a full moon."+style, reworded[3]).Function.Arguments); !slices.Equal(got, []int{0, 2}) {
		t.Errorf("rewordings of earlier prompts should be caught: %v", got)
	}
	if got := repeats("", nil, generate(series[0], series[1], reworded[1]).Function.Arguments); !slices.Equal(got, []int{2}) {
		t.Errorf("a rewording within one call should be caught: %v", got)
	}
	if got := repeats("", earlierPrompts(earlier), generate("A night ferry crosses a calm bay under a full moon."+style).Function.Arguments); len(got) > 0 {
		t.Errorf("a new scene should pass: %v", got)
	}
	// At low Variety prompts stay close, so only the same words are a repeat.
	if got := repeats("low", earlierPrompts(earlier), generate(reworded[0], " "+strings.ToUpper(series[1]), reworded[3], reworded[3]).Function.Arguments); !slices.Equal(got, []int{1, 3}) {
		t.Errorf("only exact repeats should be caught at low Variety: %v", got)
	}
}

// A chat at low Variety runs prompts close to earlier ones as written, and changes a detail of one
// given again word for word rather than its scene.
func TestLowVarietyRewritesOnlyExactRepeats(t *testing.T) {
	t.Parallel()
	const fresh = "A lighthouse keeper in a wool sweater pauses on the spiral stairs."
	s, a, asked := replying(t, `{"prompts":["`+fresh+`"]}`)
	c := Conversation{ID: "c", Model: "cloud/talker", Variety: "low"}
	check := promptCheck{before: series[:3]}
	args := json.RawMessage(generate(reworded[0], reworded[1]).Function.Arguments)
	if check.flawed(c, string(args)) {
		t.Fatal("close prompts were flawed at low Variety")
	}
	args = json.RawMessage(generate(series[0], reworded[1]).Function.Arguments)
	if got := generatePrompts(string(s.checked(t.Context(), a, c, args, check))); !slices.Equal(got, []string{fresh, reworded[1]}) {
		t.Fatalf("queued %q", got)
	}
	if len(*asked) != 1 || !strings.Contains((*asked)[0][0].Content, "keep everything else as written") {
		t.Fatalf("asked %+v", *asked)
	}
}

// anyPrompts finds nothing to write again.
func anyPrompts([]string) string { return "" }

// A repeat's writer is told the words to move away from and shown no earlier prompt, and asked once
// more when its new scene repeats one too.
func TestRewriteRepeatsNamesOnlyTheSharedWords(t *testing.T) {
	t.Parallel()
	fresh := "A diver surfaces beside a buoy with a rusted chain over one shoulder." + style
	s, a, asked := replying(t, mustJSON(t, reworded[1]), mustJSON(t, fresh))
	c := Conversation{ID: "c", Model: "cloud/talker"}
	check := promptCheck{before: series[:4], request: "More by the harbor, with a net"}
	args := json.RawMessage(generate(reworded[2]).Function.Arguments)
	got, err := s.rewriteRepeats(t.Context(), a, c.Model, c, args, []int{0}, check)
	if err != nil || !slices.Equal(generatePrompts(string(got)), []string{fresh}) {
		t.Fatalf("queued %s: %v", got, err)
	}
	if len(*asked) != 2 {
		t.Fatalf("asked %d times", len(*asked))
	}
	system := (*asked)[0][0].Content
	if !strings.Contains(system, "\n1. old, fisherman, mends, upturned, gulls, waiting, wall, beside, him") {
		t.Errorf("the writer was told %q", system)
	}
	for _, earlier := range series {
		if strings.Contains(system, strings.TrimSuffix(earlier, style)) {
			t.Errorf("the writer was shown %q", earlier)
		}
	}
}

func mustJSON(t *testing.T, prompts ...string) string {
	t.Helper()
	reply, err := json.Marshal(map[string][]string{"prompts": prompts})
	if err != nil {
		t.Fatal(err)
	}
	return string(reply)
}

// A rewrite of many prompts has room for them all, where a fixed cap cut its JSON off.
func TestRewriteRepeatsHasRoomForEveryPrompt(t *testing.T) {
	t.Parallel()
	const count = 20
	positions, prompts, fresh := make([]int, count), make([]string, count), make([]string, count)
	for i := range count {
		positions[i], prompts[i], fresh[i] = i, "An old scene", "A new scene"
	}
	allowed := 0
	s, a := testChat(t, func(ctx context.Context, _ string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		allowed = radiance.MaxTokens(ctx)
		reply, _ := json.Marshal(map[string][]string{"prompts": fresh})
		return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
	}, func(string, any) {})
	args, err := s.rewritePrompts(t.Context(), a, "cloud/talker", rewriteInstruction, json.RawMessage(generate(prompts...).Function.Arguments), positions, anyPrompts)
	if err != nil || !slices.Equal(generatePrompts(string(args)), fresh) {
		t.Fatalf("the prompts were not rewritten: %s %v", args, err)
	}
	if allowed != 7500 {
		t.Errorf("a rewrite of %d prompts may write %d tokens, want 7500", count, allowed)
	}
	room := func(n int) context.Context {
		return radiance.WithPrompts(radiance.WithJob(t.Context(), "chat-prompts"), n)
	}
	if few, many := radiance.MaxTokens(room(1)), radiance.MaxTokens(room(100)); few != 2000 || many != 16000 {
		t.Errorf("rewrites may write %d to %d tokens, want 2000 to 16000", few, many)
	}
}

// A prompt ending like most of the thread's is caught, unless the person's request gives those
// words; one ending its own way passes.
func TestSkeletonFindsSharedEndings(t *testing.T) {
	t.Parallel()
	fresh := generate(
		"A beekeeper lifts a frame heavy with honeycomb, bees crawling over her gloved hands in a meadow."+style,
		"A night bus driver leans on the wheel at the last stop, the empty seats behind him under green strip lights.",
	).Function.Arguments
	got := skeleton(series, fresh, "Some more people at work, please.")
	if len(got) != 1 || !slices.Equal(got[0], []string{"film grain muted colors eye level"}) {
		t.Fatalf("skeleton = %v", got)
	}
	if got := skeleton(series, fresh, "Keep it a"+style); len(got) != 0 {
		t.Fatalf("words the person asked for: skeleton = %v", got)
	}
	// A first batch's second prompt is already caught, its first never is, and a lone one passes.
	if got := skeleton(nil, generate(series[:2]...).Function.Arguments, ""); len(got) != 1 || len(got[1]) != 1 {
		t.Fatalf("a first batch: skeleton = %v", got)
	}
	if got := skeleton(nil, generate(series[0]).Function.Arguments, ""); len(got) != 0 {
		t.Fatalf("a lone first prompt: skeleton = %v", got)
	}
}

// A call for scenes without a prompt takes the person's words; with none to take, or no scenes, it stays as it is.
func TestSharingTakesThePersonsWords(t *testing.T) {
	for _, test := range []struct {
		args, latest, want string
		scenes             int
	}{
		{`{"prompt":""}`, "Dogs", `{"prompt":"Dogs"}`, 2},
		{`{"prompt":""}`, " ", `{"prompt":""}`, 2},
		{`{"prompt":""}`, "Dogs", `{"prompt":""}`, 0},
		{`{"prompts":["Cats"]}`, "Dogs", `{"prompts":["Cats"]}`, 2},
	} {
		if got := string(sharing(json.RawMessage(test.args), test.scenes, test.latest)); got != test.want {
			t.Errorf("sharing(%s, %d, %q) = %s", test.args, test.scenes, test.latest, got)
		}
	}
}
