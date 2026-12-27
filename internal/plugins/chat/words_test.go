package chat

import (
	"context"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
)

// A refused message ends its turn before any model reads it, and no later turn sends it to one.
func TestARefusedMessageReachesNoModel(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 8)
	var sent []string
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		for _, m := range messages {
			sent = append(sent, m.Content)
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Done."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	if turn := say(t, s, a, turns, "a teen in lingerie"); turn.Error != safety.ErrRefused.Error() || len(sent) != 0 {
		t.Fatalf("turn = %+v after sending %q", turn, sent)
	}
	turn := say(t, s, a, turns, "a lighthouse at dusk")
	s.wg.Wait()
	if all := strings.Join(sent, "\n"); turn.Error != "" || !strings.Contains(all, "lighthouse") || strings.Contains(all, "a teen in lingerie") {
		t.Fatalf("turn = %+v after sending %q", turn, sent)
	}
}
