package writer

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// generate is a generate call queuing prompts.
func generate(prompts ...string) radiance.ChatCall {
	args, _ := json.Marshal(map[string][]string{"prompts": prompts})
	return radiance.ChatCall{Function: radiance.ChatFunction{Name: "generate", Arguments: string(args)}}
}

// woman is the subject a series keeps: some words are the person's, most are the chat model's own.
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
	records := []wire.Message{{ID: 1, ChatMessage: radiance.ChatMessage{Role: "user", Content: "Korean women in their early 20s with curvy proportions, candid film photos"}}}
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
		for _, want := range []string{`["Old Korean fishermen, no hats","10 more"]`, "Never show laundry.", "Keep who is shown as written", "never add anything they rule out"} {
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

// A prompt that should have been written again and wasn't queues as it was, and its Prompt History alone says so.
func TestAPromptThatCouldNotBeRewrittenSaysSo(t *testing.T) {
	t.Parallel()
	const whole, leaning = "A heron stands in a flooded field.", "The same woman as before, now on a ferry."
	for name, c := range map[string]struct {
		flawed, reply, why string
	}{
		"a repeat":                         {chattest.Series[0], "nothing usable", notVaried},
		"a repeat its writer left alone":   {chattest.Series[0], mustJSON(t, chattest.Series[0]), notVaried},
		"one that refers back":             {leaning, "nothing usable", notWhole},
		"one that refers back, left blank": {leaning, mustJSON(t, ""), notWhole},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, _ := replying(t, slices.Repeat([]string{c.reply}, 9)...)
			ctx, wrote := WithWritings(t.Context(), "cloud/talker")
			args := json.RawMessage(generate(whole, c.flawed).Function.Arguments)
			got := promptlist.Of(string(s.Checked(ctx, a, wire.Conversation{ID: "c", Model: "cloud/talker"}, args, promptlist.Check{Before: chattest.Series[:1]})))
			if !slices.Equal(got, []string{whole, c.flawed}) {
				t.Fatalf("queued %q", got)
			}
			led := wrote.led(strings.TrimSpace(c.flawed))
			if len(led) != 2 || led[0].Step != provenance.StepChat || led[1].Step != provenance.StepSkipped || led[1].Detail != c.why || led[1].Prompt != strings.TrimSpace(c.flawed) {
				t.Errorf("its steps are %+v", led)
			}
			if led := wrote.led(whole); len(led) > 0 {
				t.Errorf("a prompt that needed nothing has steps %+v", led)
			}
		})
	}
}

// A prompt written again says why in its Prompt History: it repeated an earlier one, or referred to another.
func TestARewrittenPromptSaysWhy(t *testing.T) {
	t.Parallel()
	const fresh = "A lighthouse keeper in a wool sweater pauses on the spiral stairs."
	for flawed, why := range map[string]string{chattest.Series[0]: wasRepeat, "The same woman as before, now on a ferry.": wasLeaning} {
		s, a, _ := replying(t, mustJSON(t, fresh))
		ctx, wrote := WithWritings(t.Context(), "cloud/talker")
		got := promptlist.Of(string(s.Checked(ctx, a, wire.Conversation{ID: "c", Model: "cloud/talker"}, json.RawMessage(generate(flawed).Function.Arguments), promptlist.Check{Before: chattest.Series[:1]})))
		if led := wrote.led(fresh); !slices.Equal(got, []string{fresh}) || len(led) != 2 || led[1].Step != provenance.StepReworded || led[1].Detail != why {
			t.Errorf("queued %q by %+v, want %q", got, led, why)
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
	shared, a := chattest.New(t, func(ctx context.Context, _ string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		allowed = asking.MaxTokens(ctx)
		reply, _ := json.Marshal(map[string][]string{"prompts": fresh})
		return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
	}, func(string, any) {})
	s := testWriter(shared)
	args, err := s.rewritePrompts(t.Context(), a, "cloud/talker", rewriting.Repeated(false, ""), "", json.RawMessage(generate(prompts...).Function.Arguments), positions)
	if err != nil || !slices.Equal(promptlist.Of(string(args)), fresh) {
		t.Fatalf("the prompts were not rewritten: %s %v", args, err)
	}
	if allowed != 7500 {
		t.Errorf("a rewrite of %d prompts may write %d tokens, want 7500", count, allowed)
	}
	room := func(n int) context.Context {
		return asking.WithPrompts(asking.WithJob(t.Context(), "chat-prompts"), n)
	}
	if few, many := asking.MaxTokens(room(1)), asking.MaxTokens(room(100)); few != 2000 || many != 16000 {
		t.Errorf("rewrites may write %d to %d tokens, want 2000 to 16000", few, many)
	}
}

// What Chat's own writers add is held to Never: a prompt written again, and a message that would be the person's
// own words once they send it.
func TestChatsWritersKeepToNever(t *testing.T) {
	t.Parallel()
	never := func(s *Service) {
		s.Enabled = func(id string) bool { return id == "taste" }
		s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats", Never: true}}}}}})
	}
	const hatted, plain = "A sailor in a wide hat", "A sailor at dusk"
	s, a, asked := replying(t, mustJSON(t, hatted), mustJSON(t, plain))
	never(s)
	args, err := s.rewritePrompts(t.Context(), a, "cloud/talker", rewriting.Repeated(false, ""), "", json.RawMessage(generate("A sailor").Function.Arguments), []int{0})
	if err != nil || !slices.Equal(promptlist.Of(string(args)), []string{plain}) || len(*asked) != 2 {
		t.Fatalf("wrote %s after %d asks: %v", args, len(*asked), err)
	}
	if system := (*asked)[0][0].Content; !strings.Contains(system, taste.NeverLead+"hats") {
		t.Errorf("the writer wasn't told: %q", system)
	}
	for request, want := range map[string][]string{
		"Draw a sailor":          {"Make it stormy", "Animate it"},
		"Draw a sailor in a hat": {"Give them a hat", "Make it stormy", "Animate it"},
	} {
		s, a, _ := replying(t)
		never(s)
		s.Assistant = &choosing.Assistant{Model: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
			return `{"next":["Give them a hat","Make it stormy","Animate it"]}`, nil
		}}
		next, err := s.Next(t.Context(), a, wire.Conversation{ID: "c", Model: "cloud/talker"}, request, "Queued it.", nil, nil, nil, choosing.Hold{})
		if err != nil || !slices.Equal(next, want) {
			t.Errorf("after %q offered %q: %v", request, next, err)
		}
	}
}
