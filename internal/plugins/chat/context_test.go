package chat

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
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
		if got, err := fit(c.messages, c.limit, count(c.messages)); err != nil || got != c.want {
			t.Errorf("%s: started at %d (%v), want %d", c.name, got, err, c.want)
		}
	}
	tooLong := func(start int) (int, error) {
		if start == 0 {
			return 0, &radiance.HTTPError{Status: 400, Message: "the prompt is longer than the context"}
		}
		return 100, nil
	}
	if got, err := fit(turns, 16000, tooLong); err != nil || got != 2 {
		t.Errorf("a prompt Radiance refuses as too long should not fit: %d %v", got, err)
	}
	failing := func(int) (int, error) { return 0, errors.New("Radiance is out") }
	if _, err := fit(turns, 16000, failing); err == nil {
		t.Error("a failed count should fail the turn")
	}
	// A conversation that fits whole should probe cuts[0] once rather than binary-searching.
	var many []wire.Message
	for i := range 20 {
		many = append(many, message(int64(2*i+1), "user"), message(int64(2*i+2), "assistant"))
	}
	calls := 0
	if got, err := fit(many, 64000, func(int) (int, error) { calls++; return 1000, nil }); err != nil || got != 0 || calls != 1 {
		t.Errorf("fit on fitting 20-turn chat: start=%d calls=%d err=%v, want start=0 calls=1", got, calls, err)
	}
}

// Turns trimmed from a long chat reach the model as a summary, written once rather than every turn.
func TestChatSummarisesTrimmedTurns(t *testing.T) {
	t.Parallel()
	var summaries atomic.Int32
	systems := make(chan string, 8)
	turns := make(chan plugin.ChatTurn, 16)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		switch system := messages[0].Content; {
		case strings.HasPrefix(system, summaryInstruction):
			summaries.Add(1)
			return radiance.ChatMessage{Role: "assistant", Content: "They want lighthouses at dusk."}, nil
		case strings.HasPrefix(system, titleInstruction):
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
	if system := <-systems; strings.Contains(system, earlier) {
		t.Fatalf("a chat that fits was summarised: %q", system)
	}
	say(t, s, a, turns, long)
	if system := <-systems; !strings.Contains(system, earlier+"They want lighthouses at dusk.") || summaries.Load() != 1 {
		t.Fatalf("the trimmed turn was not summarised once: %d %q", summaries.Load(), system)
	}
}
