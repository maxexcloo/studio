package turn

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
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
	if tokens, _ := briefing.EstimateTokens(sent, nil); tokens > briefing.ContextRoom(4000) {
		t.Errorf("a prompt of about %d tokens was sent to a model with room for %d", tokens, briefing.ContextRoom(4000))
	}
}

// A cloud model whose context isn't known, or is less than its gateway says, is asked again with
// less once it refuses a prompt as too long, and its next turn starts from what was learnt.
func TestARefusalAsTooLongIsRemembered(t *testing.T) {
	t.Parallel()
	for _, listed := range []int{0, 1000000} {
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
			if tokens, _ := briefing.EstimateTokens(messages, tools); tokens > 4000 {
				refusals.Add(1)
				return radiance.ChatMessage{}, &radiance.HTTPError{Status: 400, Message: "This model's maximum context length is 4000 tokens."}
			}
			return radiance.ChatMessage{Role: "assistant", Content: strings.Repeat("Here is what I made of it. ", 80)}, nil
		}, func(kind string, value any) {
			if kind == "chat.turn" {
				turns <- value.(plugin.ChatTurn)
			}
		})
		s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
			m := radiance.Model{ID: "cloud/talker", MaxModelLen: listed}
			m.Capabilities.Chat = true
			return []radiance.Model{m}, nil
		}
		for i := range 14 {
			say(t, s, a, turns, fmt.Sprint("Go on ", i))
		}
		if got := refusals.Load(); got == 0 || got > 2 {
			t.Errorf("listed at %d, 14 turns met %d refusals of %d requests, want one or two", listed, got, asked.Load())
		}
	}
}

// Only a refusal that names the model's length is remembered, for a while; any other shrinks that turn alone.
func TestOnlyARefusalForLengthIsRemembered(t *testing.T) {
	t.Parallel()
	model := radiance.Model{ID: "cloud/talker", MaxModelLen: 1000000}
	sent := []radiance.ChatMessage{{Role: "user", Content: strings.Repeat("words ", 10000)}}
	var l limits
	if limit := l.refused(model, l.of(model), "Bad request in this context", sent, nil); limit <= 0 || limit > 20000 || l.of(model) != 1000000 {
		t.Errorf("a vague refusal retries at %d and leaves %d", limit, l.of(model))
	}
	limit := l.refused(model, l.of(model), "The context window is 16384 tokens", sent, nil)
	if limit <= 0 || limit > 20000 || l.of(model) != limit {
		t.Errorf("a refusal for length retries at %d and leaves %d", limit, l.of(model))
	}
	l.known[model.ID] = learnt{limit, time.Now().Add(-2 * remembered)}
	if got := l.of(model); got != 1000000 {
		t.Errorf("an old refusal still leaves %d", got)
	}
	local := radiance.Model{ID: "talker", MaxModelLen: 8000}
	if got := l.refused(local, 8000, "The prompt is too long", sent, nil); got != 4000 || l.of(local) != 8000 {
		t.Errorf("a local model retries at %d and keeps %d", got, l.of(local))
	}
}
