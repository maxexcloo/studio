package chat

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// Each part of a long clip is written in turn, knowing the whole clip and the part before it.
func TestLongClipPartsAreWrittenInTurn(t *testing.T) {
	t.Parallel()
	s, a, _ := uncensoredChat(t, false, false, nil)
	var asked []string
	replies := []string{"A red boat pulls away from the jetty", "Spray flies as the hull climbs a wave", "Ropes land on the far quay"}
	s.Cloud.Converse = func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages[0].Content+messages[1].Content)
		return radiance.ChatMessage{Role: "assistant", Content: `{"prompt":"` + replies[len(asked)-1] + `"}`}, nil
	}
	job := store.Job{Kind: "video", Model: radiancefake.VideoModel}
	params := map[string]json.RawMessage{"prompt": json.RawMessage(`"a boat leaves, crosses and lands"`)}
	queue.SetClipParts(params, []queue.ClipPart{{Seconds: 8}, {Seconds: 8}, {Seconds: 7}})
	if err := s.expand(t.Context(), a, &job, params); err != nil {
		t.Fatal(err)
	}
	parts := queue.ClipParts(params)
	if len(asked) != 3 || len(parts) != 3 {
		t.Fatalf("asked %d times for %d parts", len(asked), len(parts))
	}
	for i, part := range parts {
		if part.Prompt != replies[i] || !strings.Contains(asked[i], "a boat leaves, crosses and lands") || i > 0 && !strings.Contains(asked[i], replies[i-1]) {
			t.Errorf("part %d is %q, asked with %q", i+1, part.Prompt, asked[i])
		}
	}
}
