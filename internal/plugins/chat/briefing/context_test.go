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
	// Each message counts 4,000 tokens, half that before the previous turn once a level takes something,
	// so a 16,000-token context, a quarter kept for the reply, takes three of them whole.
	count := func(messages []wire.Message) func(Cut) (int, error) {
		return func(cut Cut) (int, error) {
			tokens := 4000 * (len(messages) - cut.Start)
			if older := 2 - cut.Start; older > 0 {
				tokens -= older * 500 * int(cut.Level)
			}
			return tokens, nil
		}
	}
	for _, c := range []struct {
		name     string
		messages []wire.Message
		limit    int
		want     Cut
	}{
		{"an unknown context keeps all", turns, 0, Cut{}},
		{"a large context keeps all", turns, 64000, Cut{}},
		{"old lookups go first", turns, 25400, Cut{Level: Lookups}},
		{"then old results", turns, 24000, Cut{Level: Results}},
		{"then all but their words", turns, 22700, Cut{Level: Words}},
		{"then the oldest turn", turns, 16000, Cut{Words, 2}},
		{"the newest turn stays though it doesn't fit", turns, 4000, Cut{Words, 4}},
		{"an unsaved message never starts the context", append(turns[2:4:4], message(0, "user"), message(6, "user")), 12000, Cut{Words, 3}},
	} {
		if got, err := Fit(Cuts(c.messages), c.limit, count(c.messages)); err != nil || got != c.want {
			t.Errorf("%s: cut %+v (%v), want %+v", c.name, got, err, c.want)
		}
	}
	tooLong := func(cut Cut) (int, error) {
		if cut.Start == 0 {
			return 0, &radiance.HTTPError{Status: 400, Message: "the prompt is longer than the context"}
		}
		return 100, nil
	}
	if got, err := Fit(Cuts(turns), 16000, tooLong); err != nil || got.Start != 2 {
		t.Errorf("a prompt Radiance refuses as too long should not fit: %+v %v", got, err)
	}
	failing := func(Cut) (int, error) { return 0, errors.New("Radiance is out") }
	if _, err := Fit(Cuts(turns), 16000, failing); err == nil {
		t.Error("a failed count should fail the turn")
	}
	// A conversation that fits whole is counted once.
	calls := 0
	if got, err := Fit(Cuts(turns), 64000, func(Cut) (int, error) { calls++; return 1000, nil }); err != nil || got != (Cut{}) || calls != 1 {
		t.Errorf("a fitting chat: cut=%+v calls=%d err=%v", got, calls, err)
	}
	for _, limit := range []int{0, 3000, 16000, 32768, 40000, 200000} {
		if got := LimitOf(ContextRoom(limit)); got < limit-2 || got > limit+2 {
			t.Errorf("the context whose room is %d's is %d", limit, got)
		}
	}
}

// Prompts a call already gives and long lookups from before the previous turn leave a reply's
// prompt; what a generation call did, taste and the latest turns stay whole.
func TestTrim(t *testing.T) {
	t.Parallel()
	long := `{"items":"` + strings.Repeat("x", longResult) + `"}`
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
	generates, mutates := func(tool string) bool { return tool == "generate" }, func(tool string) bool { return tool == "dream" }
	if whole := Trim(records, Whole, generates, mutates); whole[2].Content != long {
		t.Errorf("a lookup was cut with room to spare: %d", len(whole[2].Content))
	}
	if results := Trim(records, Results, generates, mutates); !strings.HasSuffix(results[8].Content, "(cut short)") || results[5].Content != long {
		t.Errorf("old results read %.40s and taste %d", results[8].Content[len(results[8].Content)-40:], len(results[5].Content))
	}
	out := Trim(records, Lookups, generates, mutates)
	for i, want := range map[int]string{5: long, 8: long, 11: `{"ahead":0,"jobs":[{"id":1},{"id":2,"prompt":"A new gull"},{"id":3}]}`, 14: long, 17: long} {
		if out[i].Content != want {
			t.Errorf("result %d reads %.80s, want %.80s", i, out[i].Content, want)
		}
	}
	if !strings.HasSuffix(out[2].Content, "(cut short; call search again for the rest)") || len(out[2].Content) > keptResult+100 {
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
			{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: "c", Content: c.result}}}, Lookups, generates, generates)
		if called := got[0].Calls[0].Function.Arguments; called != c.called || got[1].Content != c.heard || calls[0].Function.Arguments != c.arguments {
			t.Errorf("%s read %s, then %s", c.arguments, called, got[1].Content)
		}
	}
}

// Cut to words, older turns keep what the person said whole, and the newest two turns stay as they
// were. Turns left out still tell their words, as far as there is room, and what they made.
func TestThePersonsWordsAreKeptLongest(t *testing.T) {
	t.Parallel()
	never := func(string) bool { return false }
	long := strings.Repeat("x", longResult+1)
	var records []wire.Message
	said := Said{}
	for i, words := range []string{"Never use red.\nAlways keep the heron.", "Now at dusk", "Again", "One more"} {
		id := int64(10 * (i + 1))
		call := fmt.Sprint("c", i)
		said[id] = words
		records = append(records, wire.Message{ID: id, Images: []int64{7}, ChatMessage: radiance.ChatMessage{Role: "user", Content: words, Images: []string{"data:"}}},
			wire.Message{ID: id + 1, ChatMessage: radiance.ChatMessage{Role: "assistant", Content: long, Calls: []radiance.ChatCall{{ID: call, Function: radiance.ChatFunction{Name: "generate", Arguments: "{}"}}}}},
			wire.Message{ID: id + 2, ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: call, Content: fmt.Sprintf(`{"jobs":[{"id":%d}]}`, i+1)}})
	}
	brief := Brief{system: radiance.ChatMessage{Role: "system"}, made: []madeByJob{{1, []string{"101", "102"}, "A heron in reeds"}, {2, []string{"103"}, "A heron at dusk"}, {4, []string{"104"}, "A last heron"}, {5, nil, "Nothing yet"}}}
	send := func(cut Cut, room int) []radiance.ChatMessage {
		return brief.Messages(Thread{Records: records, Trimmed: Trim(records, cut.Level, never, never), Level: cut.Level, Said: said, Room: room, Summary: "Herons."}, cut.Start)
	}
	// While all fits, nothing is cut and every result has its line.
	if whole := send(Cut{}, 1000); len(whole) != 1+3*4 || whole[2].Content != long || !strings.HasSuffix(whole[10].Content, "- 101, 102: A heron in reeds\n- 103: A heron at dusk\n- 104: A last heron") {
		t.Fatalf("a chat that fits ends %q", whole[len(whole)-3].Content)
	}
	older := send(Cut{Words, 0}, 1000)
	// Its first two turns are the person's words and the start of each reply.
	if len(older) != 1+2*2+2*3 || !strings.HasPrefix(older[1].Content, "Never use red.\nAlways keep the heron.") || !strings.Contains(older[1].Content, "gallery items 7") || older[1].Images != nil ||
		len(older[2].Calls) != 0 || len(older[2].Content) > keptReply+10 || len(older[6].Calls) != 1 || older[5].Images == nil {
		t.Fatalf("older turns read %+v", older[:7])
	}
	last := older[len(older)-3].Content
	if !strings.Contains(last, "- 101, 102: A heron in reeds\n- 103: A heron at dusk") || strings.Contains(last, "A last heron") || strings.Contains(last, "Nothing yet") || strings.Contains(last, "Herons.") {
		t.Fatalf("the newest message says %q", last)
	}
	left := send(Cut{Words, 6}, 1000)
	if last := left[len(left)-3].Content; !strings.Contains(last, "Herons.") || !strings.Contains(last, "- Never use red.\n  Always keep the heron.\n- Now at dusk") {
		t.Fatalf("with two turns left out the newest message says %q", last)
	}
	// The newest words are kept where not all fit.
	if last := send(Cut{Words, 6}, 20)[4].Content; strings.Contains(last, "Never use red") || !strings.Contains(last, "- Now at dusk") {
		t.Fatalf("with little room the newest message says %q", last)
	}
}

// A chat that made much still fits a small model: its result lines take a share of the room, newest first.
func TestResultLinesLeaveRoom(t *testing.T) {
	t.Parallel()
	never := func(string) bool { return false }
	var records []wire.Message
	for i := range 20 {
		records = append(records, wire.Message{ID: int64(2*i + 1), ChatMessage: radiance.ChatMessage{Role: "user", Content: fmt.Sprintf("Wish %02d", i)}},
			wire.Message{ID: int64(2*i + 2), ChatMessage: radiance.ChatMessage{Role: "assistant", Content: strings.Repeat("Done. ", 200)}})
	}
	records = append(records, wire.Message{ID: 100, ChatMessage: radiance.ChatMessage{Role: "user", Content: "And now?"}})
	brief := Brief{system: radiance.ChatMessage{Role: "system", Content: strings.Repeat("rules ", 1000)}}
	for i := range 200 {
		brief.made = append(brief.made, madeByJob{int64(i + 1), []string{fmt.Sprint(1000 + i)}, strings.Repeat("x", shownRunes)})
	}
	for _, limit := range []int{8192, 32768, 1000000} {
		send := func(cut Cut) []radiance.ChatMessage {
			return brief.Messages(Thread{Records: records, Trimmed: Trim(records, cut.Level, never, never), Level: cut.Level, Room: ContextRoom(limit)}, cut.Start)
		}
		cut, err := Fit(Cuts(records), limit, func(cut Cut) (int, error) { return EstimateTokens(send(cut), nil) })
		if err != nil {
			t.Fatal(err)
		}
		sent := send(cut)
		tokens, _ := EstimateTokens(sent, nil)
		last := sent[len(sent)-1].Content
		if tokens > ContextRoom(limit) || !strings.Contains(last, "- 1199: ") || strings.Contains(last, "- 1000: ") != (limit == 1000000) {
			t.Errorf("at %d, cut %+v sends about %d tokens for a room of %d, with %d result lines", limit, cut, tokens, ContextRoom(limit), strings.Count(last, "\n- "))
		}
	}
}
