package writer

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// generate is a generate call queuing prompts.
func generate(prompts ...string) radiance.ChatCall {
	args, _ := json.Marshal(map[string][]string{"prompts": prompts})
	return radiance.ChatCall{Function: radiance.ChatFunction{Name: "generate", Arguments: string(args)}}
}

// woman is the subject a series keeps, in the person's own words.
const woman = "A 22-year-old Korean woman with long black hair, a slim waist and wide hips, wearing a cropped white knit top and high-waisted jeans, "

// A series keeps its subject, build and look from an earlier message through a short follow-up: none of
// its prompts, which open and end alike, is reworded, whether they come in one call or after others.
func TestRequestedSeriesIsNotReworded(t *testing.T) {
	t.Parallel()
	first := []string{
		woman + "holds a strap on a crowded subway train, looking out at passing lights." + chattest.Style,
		woman + "leans on a claw machine in a neon arcade, laughing with a plush toy." + chattest.Style,
		woman + "waits in a concert queue at dusk, checking her ticket under a street lamp." + chattest.Style,
		woman + "feeds ducks from a wooden bridge in an autumn park, scarf blowing sideways." + chattest.Style,
	}
	more := []string{
		woman + "stirs iced coffee at a riverside kiosk, bicycles passing behind." + chattest.Style,
		woman + "climbs a stone stairway between hillside houses, carrying tangerines." + chattest.Style,
		woman + "browses vinyl records in a basement shop, headphones around her neck." + chattest.Style,
	}
	c := wire.Conversation{ID: "c", Model: "cloud/talker", Instructions: "No laundry."}
	s, a, asked := replying(t)
	records := []wire.Message{{ID: 1, ChatMessage: radiance.ChatMessage{Role: "user", Content: "Pictures of " + woman + "always the same look:" + chattest.Style}}}
	for _, step := range []struct {
		said    string
		prompts []string
	}{{"", first}, {"make 10 more with different outfits", more}} {
		if step.said != "" {
			records = append(records, wire.Message{ID: 3, ChatMessage: radiance.ChatMessage{Role: "user", Content: step.said}})
		}
		before, said := promptlist.AskedBefore(records, nil)
		check := promptlist.Check{Before: before, Said: said}
		args := generate(step.prompts...).Function.Arguments
		if check.Flawed(c, args) {
			t.Errorf("after %q, repeats = %v", said, check.Repeating(c, args))
		}
		if got := promptlist.Of(string(s.Checked(t.Context(), a, c, json.RawMessage(args), check))); !slices.Equal(got, step.prompts) {
			t.Errorf("queued %q", got)
		}
		records = append(records, wire.Message{ID: 2, ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{generate(step.prompts...)}}})
	}
	if len(*asked) != 0 {
		t.Errorf("a writer was asked %d times", len(*asked))
	}
	// Places the person names are pictures of their own, however few words tell them apart.
	if got := promptlist.Repeats("", nil, []string{woman + "on a train." + chattest.Style, woman + "in an arcade." + chattest.Style}, "On a train, then in an arcade"); len(got) > 0 {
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
	check := promptlist.Check{Before: chattest.Series[:3]}
	args := json.RawMessage(generate(chattest.Reworded[0], chattest.Reworded[1]).Function.Arguments)
	if check.Flawed(c, string(args)) {
		t.Fatal("close prompts were flawed at low Variety")
	}
	args = json.RawMessage(generate(chattest.Series[0], chattest.Reworded[1]).Function.Arguments)
	if got := promptlist.Of(string(s.Checked(t.Context(), a, c, args, check))); !slices.Equal(got, []string{fresh, chattest.Reworded[1]}) {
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
	fresh := "An old fisherman pours tea from a dented flask in a boat shed, ropes coiled on hooks above." + chattest.Style
	for variety, first := range map[string]string{"": chattest.Reworded[1], "low": chattest.Series[1]} {
		s, a, asked := replying(t, mustJSON(t, first), mustJSON(t, fresh))
		c := wire.Conversation{ID: "c", Model: "cloud/talker", Variety: variety, Instructions: "Never show laundry."}
		check := promptlist.Check{Before: chattest.Series[:4], Said: []string{"Old Korean fishermen, no hats", "10 more"}}
		got := s.Checked(t.Context(), a, c, json.RawMessage(generate(chattest.Series[2]).Function.Arguments), check)
		if !slices.Equal(promptlist.Of(string(got)), []string{fresh}) {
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
		for _, earlier := range chattest.Series {
			if strings.Contains(system, strings.TrimSuffix(earlier, chattest.Style)) {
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
	if err != nil || !slices.Equal(promptlist.Of(string(args)), fresh) {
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

// A batch that says the same in a third of its prompts, or opens them in one shape, has those after the first
// few written again without it, told what it is and what the person asked for, which stays.
func TestABatchesStockWordingIsWrittenAgain(t *testing.T) {
	t.Parallel()
	list := []string{
		"A candid photograph of a potter in a blue apron at the wheel, soft natural window light on her hands.",
		"A candid photograph of a potter in a blue apron glazing a jug, soft natural window light on the shelves.",
		"A candid photograph of a potter in a blue apron stacking a kiln, soft natural window light on the brick.",
		"Rain beats on a yard where a potter in a blue apron drags sacks of clay under a tarpaulin.",
		"A candid photograph of a potter in a blue apron sweeping up shards, soft natural window light on the floor.",
	}
	fresh := []string{"Heat shimmers over a brick kiln as a potter in a blue apron slides in the last tray.", "Shards skitter ahead of a broom pushed by a potter in a blue apron."}
	s, a, asked := replying(t, mustJSON(t, fresh...))
	check := promptlist.Check{Said: []string{"Potters in a blue apron at work"}}
	args := json.RawMessage(generate(list...).Function.Arguments)
	for variety, want := range map[string][]string{"low": list, "": {list[0], list[1], fresh[0], list[3], fresh[1]}} {
		c := wire.Conversation{ID: "c", Model: "cloud/talker", Variety: variety}
		if got := promptlist.Of(string(s.Checked(t.Context(), a, c, args, check))); !slices.Equal(got, want) {
			t.Errorf("at variety %q queued %q", variety, got)
		}
	}
	if len(*asked) != 1 {
		t.Fatalf("asked %d times", len(*asked))
	}
	system := (*asked)[0][0].Content
	for _, want := range []string{"soft natural window light", "a candid photograph of a potter in a", "Potters in a blue apron at work"} {
		if !strings.Contains(system, want) {
			t.Errorf("the writer wasn't told %q: %s", want, system)
		}
	}
	// One person described alike throughout is there on purpose, as are the words Taste always wants.
	const who = "She is a weaver of sixty with long grey braids and a scar on her chin."
	same := generate(who+" Snow falls on fine linen thread.", who+" In June she dyes fine linen thread outside.", who+" Lamps burn low over fine linen thread.").Function.Arguments
	if got := (promptlist.Check{Same: true, Always: "fine linen thread"}).Shared(wire.Conversation{}, same); len(got) > 0 {
		t.Errorf("one person's description is stock: %+v", got)
	}
	if got := (promptlist.Check{Always: "fine linen thread"}).Shared(wire.Conversation{}, same); len(got) != 1 {
		t.Errorf("without one person, the third prompt shares %+v", got)
	}
}
