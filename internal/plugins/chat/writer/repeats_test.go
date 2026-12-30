package writer

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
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

// A new scene in a shared look passes, and a light rewording of an earlier scene doesn't.
func TestRepeatsTellsRewordingsFromNewScenes(t *testing.T) {
	t.Parallel()
	const ferry = "A night ferry crosses a calm bay under a full moon." + style
	if got := Repeats("", nil, series, ""); len(got) > 0 {
		t.Errorf("new scenes should pass: %v", got)
	}
	for i, prompt := range reworded {
		if got := Repeats("", series[i:i+1], []string{prompt}, ""); len(got) != 1 {
			t.Errorf("a rewording should be caught in a new thread: %q", prompt)
		}
		if got := Repeats("", series, []string{prompt}, ""); len(got) != 1 {
			t.Errorf("a rewording should be caught once the thread has a look: %q", prompt)
		}
	}
	if got := Repeats("", series, []string{reworded[0], ferry, reworded[3]}, ""); !slices.Equal(got, []int{0, 2}) {
		t.Errorf("rewordings of earlier prompts should be caught: %v", got)
	}
	if got := Repeats("", nil, []string{series[0], series[1], reworded[1]}, ""); !slices.Equal(got, []int{2}) {
		t.Errorf("a rewording within one call should be caught: %v", got)
	}
	// The person's own words make no repeat, but the same prompt word for word is one.
	if got := Repeats("", series, []string{ferry, " " + strings.ToUpper(series[1])}, strings.Join(series, " ")); !slices.Equal(got, []int{1}) {
		t.Errorf("only the exact repeat should be caught: %v", got)
	}
	// At low Variety prompts stay close, so only the same words are a repeat.
	if got := Repeats("low", series, []string{reworded[0], " " + strings.ToUpper(series[1]), reworded[3], reworded[3]}, ""); !slices.Equal(got, []int{1, 3}) {
		t.Errorf("only exact repeats should be caught at low Variety: %v", got)
	}
}

// woman is the subject a series keeps: some words are the person's, most are the chat model's own.
const woman = "A 22-year-old Korean woman with long black hair, a slim waist and wide hips, wearing a cropped white knit top and high-waisted jeans, "

// A series keeps its subject, build and look from an earlier message through a short follow-up: none of
// its prompts, which open and end alike, is reworded, whether they come in one call or after others.
func TestRequestedSeriesIsNotReworded(t *testing.T) {
	t.Parallel()
	first := []string{
		woman + "holds a strap on a crowded subway train, looking out at passing lights." + style,
		woman + "leans on a claw machine in a neon arcade, laughing with a plush toy." + style,
		woman + "waits in a concert queue at dusk, checking her ticket under a street lamp." + style,
		woman + "feeds ducks from a wooden bridge in an autumn park, scarf blowing sideways." + style,
	}
	more := []string{
		woman + "stirs iced coffee at a riverside kiosk, bicycles passing behind." + style,
		woman + "climbs a stone stairway between hillside houses, carrying tangerines." + style,
		woman + "browses vinyl records in a basement shop, headphones around her neck." + style,
	}
	c := wire.Conversation{ID: "c", Model: "cloud/talker", Instructions: "No laundry."}
	s, a, asked := replying(t)
	records := []wire.Message{{ID: 1, ChatMessage: radiance.ChatMessage{Role: "user", Content: "Korean women in their early 20s with curvy proportions, candid film photos"}}}
	for _, step := range []struct {
		said    string
		prompts []string
	}{{"", first}, {"make 10 more with different outfits", more}} {
		if step.said != "" {
			records = append(records, wire.Message{ID: 3, ChatMessage: radiance.ChatMessage{Role: "user", Content: step.said}})
		}
		before, said := AskedBefore(records, nil)
		check := PromptCheck{Before: before, Said: said}
		args := generate(step.prompts...).Function.Arguments
		if check.Flawed(c, args) {
			t.Errorf("after %q, repeats = %v", said, check.repeats(c, args))
		}
		if got := GeneratePrompts(string(s.Checked(t.Context(), a, c, json.RawMessage(args), check))); !slices.Equal(got, step.prompts) {
			t.Errorf("queued %q", got)
		}
		records = append(records, wire.Message{ID: 2, ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{generate(step.prompts...)}}})
	}
	if len(*asked) != 0 {
		t.Errorf("a writer was asked %d times", len(*asked))
	}
	// Places the person names are pictures of their own, however few words tell them apart.
	if got := Repeats("", nil, []string{woman + "on a train." + style, woman + "in an arcade." + style}, "On a train, then in an arcade"); len(got) > 0 {
		t.Errorf("the places asked for repeat: %v", got)
	}
}

// A chat at low Variety runs prompts close to earlier ones as written, and changes a detail of one
// given again word for word rather than its scene.
func TestLowVarietyRewritesOnlyExactRepeats(t *testing.T) {
	t.Parallel()
	const fresh = "A lighthouse keeper in a wool sweater pauses on the spiral stairs."
	s, a, asked := replying(t, `{"prompts":["`+fresh+`"]}`)
	c := wire.Conversation{ID: "c", Model: "cloud/talker", Variety: "low"}
	check := PromptCheck{Before: series[:3]}
	args := json.RawMessage(generate(reworded[0], reworded[1]).Function.Arguments)
	if check.Flawed(c, string(args)) {
		t.Fatal("close prompts were flawed at low Variety")
	}
	args = json.RawMessage(generate(series[0], reworded[1]).Function.Arguments)
	if got := GeneratePrompts(string(s.Checked(t.Context(), a, c, args, check))); !slices.Equal(got, []string{fresh, reworded[1]}) {
		t.Fatalf("queued %q", got)
	}
	if len(*asked) != 1 || !strings.Contains((*asked)[0][0].Content, "keep everything else as written") {
		t.Fatalf("asked %+v", *asked)
	}
}

// anyPrompts finds nothing to write again.
func anyPrompts([]string) string { return "" }

// A repeat's writer is told all the person asked for in the chat, and to keep to it, but shown no earlier
// prompt, and is asked once more when its new picture repeats one too.
func TestRewriteRepeatsKeepsToWhatWasAsked(t *testing.T) {
	t.Parallel()
	fresh := "An old fisherman pours tea from a dented flask in a boat shed, ropes coiled on hooks above." + style
	for variety, first := range map[string]string{"": reworded[1], "low": series[1]} {
		s, a, asked := replying(t, mustJSON(t, first), mustJSON(t, fresh))
		c := wire.Conversation{ID: "c", Model: "cloud/talker", Variety: variety, Instructions: "Never show laundry."}
		check := PromptCheck{Before: series[:4], Said: []string{"Old Korean fishermen, no hats", "10 more"}}
		got := s.Checked(t.Context(), a, c, json.RawMessage(generate(series[2]).Function.Arguments), check)
		if !slices.Equal(GeneratePrompts(string(got)), []string{fresh}) {
			t.Fatalf("queued %s", got)
		}
		if len(*asked) != 2 {
			t.Fatalf("asked %d times", len(*asked))
		}
		system := (*asked)[0][0].Content
		for _, want := range []string{`["Old Korean fishermen, no hats","10 more"]`, "Never show laundry.", "Keep the subject as written", "ethnicity, gender, age, build", "never add anything they rule out"} {
			if !strings.Contains(system, want) {
				t.Errorf("the writer wasn't told %q: %q", want, system)
			}
		}
		for _, never := range []string{"change the subject", "move away from", "moving away"} {
			if strings.Contains(strings.ToLower(system), never) {
				t.Errorf("the writer was told to %q", never)
			}
		}
		for _, earlier := range series {
			if strings.Contains(system, strings.TrimSuffix(earlier, style)) {
				t.Errorf("the writer was shown %q", earlier)
			}
		}
	}
}

// A long chat's oldest messages are left out of what a rewriter is told, never its latest.
func TestTheirWordsKeepsTheLatest(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("x", mostSaid)
	if got := theirWords([]string{"No hats", long, "latest"}, ""); strings.Contains(got, "No hats") || strings.Contains(got, "xx") || !strings.Contains(got, `["latest"]`) {
		t.Errorf("told %.200q", got)
	}
	if got := theirWords([]string{"No hats", long}, ""); strings.Contains(got, "No hats") || !strings.Contains(got, long) {
		t.Errorf("told %.200q", got)
	}
	if got := theirWords(nil, " "); got != "" {
		t.Errorf("told %q of nothing said", got)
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
	shared, a := chattest.New(t, func(ctx context.Context, _ string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		allowed = radiance.MaxTokens(ctx)
		reply, _ := json.Marshal(map[string][]string{"prompts": fresh})
		return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
	}, func(string, any) {})
	s := testWriter(shared)
	args, err := s.rewritePrompts(t.Context(), a, "cloud/talker", rewriteInstruction, json.RawMessage(generate(prompts...).Function.Arguments), positions, anyPrompts)
	if err != nil || !slices.Equal(GeneratePrompts(string(args)), fresh) {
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
		if got := string(Sharing(json.RawMessage(test.args), test.scenes, test.latest)); got != test.want {
			t.Errorf("sharing(%s, %d, %q) = %s", test.args, test.scenes, test.latest, got)
		}
	}
}
