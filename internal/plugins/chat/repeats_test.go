package chat

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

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
				highest = max(highest, overlap(a, b, c.ignore))
			}
		}
		lowest := 1.0
		for i, b := range reworded {
			lowest = min(lowest, overlap(series[i], b, c.ignore))
		}
		t.Logf("ignoring %d words, new scenes overlap at most %.2f; rewordings at least %.2f; threshold %.2f", len(c.ignore), highest, lowest, c.threshold)
		if highest >= c.threshold || lowest < c.threshold {
			t.Errorf("threshold %.2f doesn't separate new scenes (up to %.2f) from rewordings (from %.2f)", c.threshold, highest, lowest)
		}
	}
	earlier := []radiance.ChatCall{generate(series...)}
	if got := repeats(earlierPrompts(earlier), generate(reworded[0], "A night ferry crosses a calm bay under a full moon."+style, reworded[3]).Function.Arguments); !slices.Equal(got, []int{0, 2}) {
		t.Errorf("rewordings of earlier prompts should be caught: %v", got)
	}
	if got := repeats(nil, generate(series[0], series[1], reworded[1]).Function.Arguments); !slices.Equal(got, []int{2}) {
		t.Errorf("a rewording within one call should be caught: %v", got)
	}
	if got := repeats(earlierPrompts(earlier), generate("A night ferry crosses a calm bay under a full moon."+style).Function.Arguments); len(got) > 0 {
		t.Errorf("a new scene should pass: %v", got)
	}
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
	args, err := s.rewritePrompts(t.Context(), a, "cloud/talker", rewriteInstruction, json.RawMessage(generate(prompts...).Function.Arguments), positions, nil)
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
