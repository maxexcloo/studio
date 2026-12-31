package turn

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/conversing"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Turns trimmed from a long chat reach the model as a summary, written once rather than every turn.
func TestChatSummarisesTrimmedTurns(t *testing.T) {
	t.Parallel()
	var summaries atomic.Int32
	systems := make(chan string, 8)
	turns := make(chan plugin.ChatTurn, 16)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		switch system := messages[0].Content; {
		case strings.HasPrefix(system, "Condense this earlier part"):
			summaries.Add(1)
			return radiance.ChatMessage{Role: "assistant", Content: "They want lighthouses at dusk."}, nil
		case strings.HasPrefix(system, "Title this conversation"):
			return radiance.ChatMessage{Role: "assistant", Content: "Lighthouses"}, nil
		default:
			systems <- system + messages[len(messages)-1].Content
			return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
		}
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		m := radiance.Model{ID: "cloud/talker", MaxModelLen: 3000}
		m.Capabilities.Chat = true
		return []radiance.Model{m}, nil
	}
	long := strings.Repeat("lighthouse at dusk ", 260)
	say(t, s, a, turns, long)
	if system := <-systems; strings.Contains(system, "Earlier in this conversation") {
		t.Fatalf("a chat that fits was summarised: %q", system)
	}
	say(t, s, a, turns, long)
	if system := <-systems; !strings.Contains(system, "Earlier in this conversation, before the messages you can see: They want lighthouses at dusk.") || summaries.Load() != 1 {
		t.Fatalf("the trimmed turn was not summarised once: %d %q", summaries.Load(), system)
	}
}

// A chat far beyond its model's context still tells the model all the person said, word for word.
func TestALongChatKeepsThePersonsWords(t *testing.T) {
	t.Parallel()
	prompts := make(chan []radiance.ChatMessage, 32)
	turns := make(chan plugin.ChatTurn, 64)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		switch system := messages[0].Content; {
		case strings.HasPrefix(system, "Condense this earlier part"):
			return radiance.ChatMessage{Role: "assistant", Content: "They want herons."}, nil
		case strings.HasPrefix(system, "Title this conversation"):
			return radiance.ChatMessage{Role: "assistant", Content: "Herons"}, nil
		default:
			prompts <- messages
			return radiance.ChatMessage{Role: "assistant", Content: strings.Repeat("Here is what I made of it. ", 100)}, nil
		}
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		m := radiance.Model{ID: "cloud/talker", MaxModelLen: 4000}
		m.Capabilities.Chat = true
		return []radiance.Model{m}, nil
	}
	var sent []radiance.ChatMessage
	wants := func(i int) string { return fmt.Sprintf("Wish %d: never lose the heron number %d.", i, i) }
	for i := range 16 {
		say(t, s, a, turns, wants(i))
		sent = <-prompts
	}
	var all strings.Builder
	for _, m := range sent {
		all.WriteString(m.Content + "\n")
	}
	kept := 0
	for i := range 16 {
		if strings.Contains(all.String(), wants(i)) {
			kept++
		}
	}
	if kept != 16 {
		t.Errorf("the model still sees %d of the person's 16 messages, in %d messages of %d characters", kept, len(sent), all.Len())
	}
	if tokens, _ := conversing.EstimateTokens(sent, nil); tokens > conversing.ContextRoom(4000) {
		t.Errorf("a prompt of about %d tokens was sent to a model with room for %d", tokens, conversing.ContextRoom(4000))
	}
}

// A cloud model whose context isn't known, or is less than its gateway says, is asked again with
// less once it refuses a prompt as too long, and its next turns start from what was learnt.
func TestARefusalAsTooLongIsRemembered(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		listed int
		says   string
	}{{0, "This model's maximum context length is 40000 tokens."}, {1000000, "This model's maximum context length is 40000 tokens."}, {1000000, "The prompt exceeds the context window."}} {
		var refusals, asked atomic.Int32
		turns := make(chan plugin.ChatTurn, 64)
		s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			switch system := messages[0].Content; {
			case strings.HasPrefix(system, "Condense this earlier part"):
				return radiance.ChatMessage{Role: "assistant", Content: "They want herons."}, nil
			case strings.HasPrefix(system, "Title this conversation"):
				return radiance.ChatMessage{Role: "assistant", Content: "Herons"}, nil
			}
			asked.Add(1)
			if tokens, _ := conversing.EstimateTokens(messages, tools); tokens > 40000 {
				refusals.Add(1)
				return radiance.ChatMessage{}, &radiance.HTTPError{Status: 400, Message: c.says}
			}
			return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
		}, func(kind string, value any) {
			if kind == "chat.turn" {
				turns <- value.(plugin.ChatTurn)
			}
		})
		s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
			m := radiance.Model{ID: "cloud/talker", MaxModelLen: c.listed}
			m.Capabilities.Chat = true
			return []radiance.Model{m}, nil
		}
		for i := range 14 {
			say(t, s, a, turns, fmt.Sprint(i, strings.Repeat(" go on with the herons", 1000)))
		}
		if got := refusals.Load(); got == 0 || got > 2 {
			t.Errorf("listed at %d and saying %q, 14 turns met %d refusals of %d requests, want one or two", c.listed, c.says, got, asked.Load())
		}
	}
}

// What one chat's refusal teaches cuts every chat on the model, so only one about the model's context does.
func TestOnlyAModelsOwnContextIsLearnt(t *testing.T) {
	t.Parallel()
	model := radiance.Model{ID: "cloud/talker", MaxModelLen: 1000000}
	// About 600 tokens and 90,000.
	short := []radiance.ChatMessage{{Role: "user", Content: strings.Repeat("words ", 400)}}
	long := []radiance.ChatMessage{{Role: "user", Content: strings.Repeat("words ", 60000)}}
	for _, c := range []struct {
		says string
		sent []radiance.ChatMessage
		want int
	}{
		{"Invalid 'messages[3].tool_calls[0].id': string too long. Expected a string with maximum length 40", short, 1000000},
		{"Invalid 'messages[3].tool_calls[0].id': string too long. Expected a string with maximum length 40", long, 1000000},
		{"The document is too long: at most 100 pages", long, 1000000},
		{"Bad request in this context", long, 1000000},
		{"The context window was exceeded", short, 1000000},
		{"This model's maximum context length is 8192 tokens", long, 1000000},
		{"This model's maximum context length is 200,000 tokens", short, 200000},
		{"This model has a context limit of 64k tokens", long, 64000},
		{"prompt is too long: 210000 tokens > 200000 maximum", short, 200000},
		// The size sent is a guess, and was too low.
		{"This model's maximum context length is 100000 tokens", long, conversing.LimitOf(90007 * 3 / 4)},
		{"The context window was exceeded", long, conversing.LimitOf(90007 * 3 / 4)},
	} {
		var l limits
		tokens, _ := conversing.EstimateTokens(c.sent, nil)
		turn := l.refused(model, l.of(model), c.says, c.sent, nil)
		if room := conversing.ContextRoom(turn); room <= 0 || room >= tokens {
			t.Errorf("%q sent %d tokens again with room for %d", c.says, tokens, room)
		}
		// The next chat on the model.
		if got := l.of(model); got < c.want-20 || got > c.want+20 {
			t.Errorf("%q leaves other chats %d tokens, want %d", c.says, got, c.want)
		}
	}
	var l limits
	l.refused(model, 0, "maximum context length is 200000 tokens", long, nil)
	l.known[model.ID] = learnt{200000, time.Now().Add(-2 * remembered)}
	if got := l.of(model); got != 1000000 {
		t.Errorf("an old refusal still leaves %d", got)
	}
	local := radiance.Model{ID: "talker", MaxModelLen: 8000}
	if got := l.refused(local, 8000, "The prompt is too long", long, nil); got != 4000 || l.of(local) != 8000 {
		t.Errorf("a local model retries at %d and keeps %d", got, l.of(local))
	}
}

// A chat says how much of its model's context it has left, none once it no longer fits, and nothing
// for a model whose context isn't known. A summary the person corrects reaches the model as they wrote it.
func TestAChatSaysItsRoomAndTakesACorrectedSummary(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 64)
	prompts, briefs := make(chan string, 32), make(chan string, 32)
	// The summary last told of to the account's screens.
	var told atomic.Value
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		switch system := messages[0].Content; {
		case strings.HasPrefix(system, "Condense this earlier part"):
			briefs <- messages[1].Content
			return radiance.ChatMessage{Role: "assistant", Content: "They want red herons."}, nil
		case strings.HasPrefix(system, "Title this conversation"):
			return radiance.ChatMessage{Role: "assistant", Content: "Herons"}, nil
		default:
			prompts <- messages[len(messages)-1].Content
			return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
		}
	}, func(kind string, value any) {
		switch kind {
		case "chat.turn":
			turns <- value.(plugin.ChatTurn)
		case "chat.conversation.changed":
			if c := value.(wire.Conversation); c.Summary != "" {
				told.Store(c.Summary)
			}
		}
	})
	limit := 0
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		m := radiance.Model{ID: "cloud/talker", MaxModelLen: limit}
		m.Capabilities.Chat = true
		return []radiance.Model{m}, nil
	}
	left := func() int {
		t.Helper()
		c, err := s.conversations.Lookup(t.Context(), a.ID, "c")
		if err != nil {
			t.Fatal(err)
		}
		if c.RoomLeft == nil {
			return -1
		}
		return *c.RoomLeft
	}
	say(t, s, a, turns, "Herons")
	if got := left(); got != -1 {
		t.Errorf("a chat whose model's context isn't known has %d%% left", got)
	}
	limit = 1000000
	say(t, s, a, turns, "More herons")
	if got := left(); got < 97 || got > 100 {
		t.Errorf("a short chat has %d%% left of a large context", got)
	}
	limit = 3000
	long := strings.Repeat("a heron at dusk ", 300)
	say(t, s, a, turns, long)
	say(t, s, a, turns, long)
	if got := left(); got != 0 {
		t.Errorf("a chat that no longer fits has %d%% left", got)
	}
	if got := told.Load(); got != "They want red herons." {
		t.Errorf("screens heard the summary %v", got)
	}
	corrected := "They want blue herons."
	if _, err := s.conversations.Edit(t.Context(), a, wire.ConversationEdit{ConversationPath: wire.ConversationPath{ID: "c"}, Summary: new("  " + corrected + " ")}); err != nil {
		t.Fatal(err)
	}
	if page, err := s.conversations.Open(t.Context(), a, wire.ThreadQuery{ConversationPath: wire.ConversationPath{ID: "c"}}); err != nil || page.Conversation.Summary != corrected {
		t.Errorf("the summary reads %q, %v", page.Conversation.Summary, err)
	}
	if got := told.Load(); got != corrected {
		t.Errorf("screens heard the correction %v", got)
	}
	if _, err := s.conversations.Edit(t.Context(), a, wire.ConversationEdit{ConversationPath: wire.ConversationPath{ID: "c"}, Summary: new(" ")}); err == nil {
		t.Error("an empty summary was taken")
	}
	for len(prompts) > 0 {
		<-prompts
	}
	for len(briefs) > 0 {
		<-briefs
	}
	say(t, s, a, turns, "Go on")
	if got := <-prompts; !strings.Contains(got, corrected) {
		t.Errorf("the model was told %q", got)
	}
	// A new chat carries on from all of it, the correction and what was said since included.
	whole, err := s.Summarise(t.Context(), a, wire.ConversationPath{ID: "c"})
	if err != nil || whole.Summary != "They want red herons." {
		t.Errorf("the whole chat is summarised as %q, %v", whole.Summary, err)
	}
	if brief := <-briefs; !strings.Contains(brief, corrected) || !strings.Contains(brief, "User: Go on") {
		t.Errorf("the whole chat's summary was written from %.200q", brief)
	}
	for range 4 {
		say(t, s, a, turns, long)
	}
	select {
	case brief := <-briefs:
		if !strings.Contains(brief, "which the person corrected; keep all it says unless they changed it since: "+corrected) {
			t.Errorf("the next summary was written from %.200q", brief)
		}
	default:
		t.Error("no later summary was written")
	}
}
