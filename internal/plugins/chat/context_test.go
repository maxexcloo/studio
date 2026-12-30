package chat

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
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
