package briefing

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestFitKeepsTheNewestTurnsThatFit(t *testing.T) {
	t.Parallel()
	message := func(id int64, role string) wire.Message {
		return wire.Message{ID: id, Role: role}
	}
	turns := []wire.Message{message(1, "user"), message(2, "assistant"), message(3, "user"), message(4, "assistant"), message(5, "user")}
	// Each message counts 4,000 tokens, so a 16,000-token context, a quarter kept for the reply,
	// takes three of them.
	count := func(messages []wire.Message) func(int) (int, error) {
		return func(start int) (int, error) { return 4000 * (len(messages) - start), nil }
	}
	for _, c := range []struct {
		name     string
		messages []wire.Message
		limit    int
		want     int
	}{
		{"an unknown context keeps all", turns, 0, 0},
		{"a large context keeps all", turns, 64000, 0},
		{"the oldest turn goes", turns, 16000, 2},
		{"the newest turn stays though it doesn't fit", turns, 4000, 4},
		{"an unsaved message never starts the context", append(turns[2:4:4], message(0, "user"), message(6, "user")), 12000, 3},
	} {
		if got, err := Fit(c.messages, c.limit, count(c.messages)); err != nil || got != c.want {
			t.Errorf("%s: started at %d (%v), want %d", c.name, got, err, c.want)
		}
	}
	tooLong := func(start int) (int, error) {
		if start == 0 {
			return 0, &radiance.HTTPError{Status: 400, Message: "the prompt is longer than the context"}
		}
		return 100, nil
	}
	if got, err := Fit(turns, 16000, tooLong); err != nil || got != 2 {
		t.Errorf("a prompt Radiance refuses as too long should not fit: %d %v", got, err)
	}
	failing := func(int) (int, error) { return 0, errors.New("Radiance is out") }
	if _, err := Fit(turns, 16000, failing); err == nil {
		t.Error("a failed count should fail the turn")
	}
	// A conversation that fits whole should probe cuts[0] once rather than binary-searching.
	var many []wire.Message
	for i := range 20 {
		many = append(many, message(int64(2*i+1), "user"), message(int64(2*i+2), "assistant"))
	}
	calls := 0
	if got, err := Fit(many, 64000, func(int) (int, error) { calls++; return 1000, nil }); err != nil || got != 0 || calls != 1 {
		t.Errorf("fit on fitting 20-turn chat: start=%d calls=%d err=%v, want start=0 calls=1", got, calls, err)
	}
}

// Prompts a call already gives and long lookups from before the previous turn leave a reply's
// prompt; what a generation call did, taste and the latest turns stay whole.
func TestTrim(t *testing.T) {
	t.Parallel()
	long := `{"items":"` + strings.Repeat("x", longLookup) + `"}`
	var records []wire.Message
	turn := func(tool, arguments, result string) {
		id := fmt.Sprint(len(records))
		records = append(records, wire.Message{ID: int64(len(records) + 1), ChatMessage: radiance.ChatMessage{Role: "user", Content: "Go on"}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: id, Function: radiance.ChatFunction{Name: tool, Arguments: arguments}}}}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: id, Content: result}})
	}
	turn("search", `{}`, long)
	turn("taste", `{}`, long)
	turn("dream", `{}`, long)
	turn("generate", `{"prompts":["A heron"]}`, `{"jobs":[{"id":1,"prompt":"A heron"},{"id":2,"prompt":"A new gull"},{"id":3,"prompt":"A new gull"}],"ahead":0}`)
	turn("search", `{}`, long)
	turn("search", `{}`, long)
	out := Trim(records, func(tool string) bool { return tool == "generate" }, func(tool string) bool { return tool == "dream" })
	for i, want := range map[int]string{5: long, 8: long, 11: `{"ahead":0,"jobs":[{"id":1},{"id":2,"prompt":"A new gull"},{"id":3}]}`, 14: long, 17: long} {
		if out[i].Content != want {
			t.Errorf("result %d reads %.80s, want %.80s", i, out[i].Content, want)
		}
	}
	if !strings.HasSuffix(out[2].Content, "(cut short; call search again for the rest)") || len(out[2].Content) > keptLookup+100 {
		t.Errorf("an old lookup stays long: %d", len(out[2].Content))
	}
}

func TestAboutVideo(t *testing.T) {
	t.Parallel()
	said := func(words string) []wire.Message {
		return []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: words}}}
	}
	call := radiance.ChatCall{Function: radiance.ChatFunction{Name: "generate", Arguments: `{"kind":"video"}`}}
	for name, test := range map[string]struct {
		c       wire.Conversation
		records []wire.Message
		want    bool
	}{
		"pictures":     {records: said("A 35mm film photo of an eclipse")},
		"asked for":    {records: said("Now make a video of it"), want: true},
		"instructions": {c: wire.Conversation{Instructions: "Everything here is an animation"}, records: said("A heron"), want: true},
		"called":       {records: []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}}}, want: true},
	} {
		if got := AboutVideo(test.c, test.records); got != test.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

// A call from when Chat left scenes to other writers reads as one that gave their prompts, which its result
// then leaves out; one that made nothing only loses the argument.
func TestTrimShowsNoCallForScenes(t *testing.T) {
	t.Parallel()
	generates := func(tool string) bool { return tool == "generate" }
	for _, c := range []struct{ arguments, result, called, heard string }{
		{`{"prompt":"Dogs","scenes":2,"title":"Dogs"}`, `{"jobs":[{"id":1,"prompt":"A beagle digs"},{"id":2,"prompt":"A terrier runs"},{"id":3,"prompt":"A terrier runs"}]}`,
			`{"prompts":["A beagle digs","A terrier runs"],"title":"Dogs"}`, `{"jobs":[{"id":1},{"id":2},{"id":3}]}`},
		{`{"prompt":"Dogs","scenes":2}`, `{"error":"No"}`, `{"prompt":"Dogs"}`, `{"error":"No"}`},
		{`{"prompts":["A heron"]}`, `{"jobs":[{"id":1,"prompt":"A heron"}]}`, `{"prompts":["A heron"]}`, `{"jobs":[{"id":1}]}`},
	} {
		calls := []radiance.ChatCall{{ID: "c", Function: radiance.ChatFunction{Name: "generate", Arguments: c.arguments}}}
		got := Trim([]wire.Message{{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: calls}},
			{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: "c", Content: c.result}}}, generates, generates)
		if called := got[0].Calls[0].Function.Arguments; called != c.called || got[1].Content != c.heard || calls[0].Function.Arguments != c.arguments {
			t.Errorf("%s read %s, then %s", c.arguments, called, got[1].Content)
		}
	}
}
