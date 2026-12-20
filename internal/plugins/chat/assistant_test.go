package chat

import (
	"context"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestAskChangeRewritesRelativePhrases(t *testing.T) {
	replies := []string{`{"prompt":"a clown with a bigger mouth"}`, `{"prompt":"a clown with a wide, full-lipped mouth"}`}
	var asked [][]radiance.ChatMessage
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(asked)-1]}, nil
	}, func(string, any) {})
	draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: actionRecreate, Prompt: "a clown with a mouth", Change: "Bigger mouth"}, queue.Capabilities{Kind: "image"})
	if err != nil {
		t.Fatal(err)
	}
	if len(asked) != 2 || !strings.Contains(asked[1][len(asked[1])-1].Content, `"bigger mouth"`) {
		t.Fatalf("the copied phrase was not sent back once: %+v", asked)
	}
	if got := string(draft.Patch["prompt"]); got != `"a clown with a wide, full-lipped mouth"` {
		t.Fatalf("prompt = %s", got)
	}
}

func TestCopiedComparativeAllowsWordsThatBelong(t *testing.T) {
	for _, c := range []struct{ change, before, after, want string }{
		{"make it  Darker sky", "a field", "a field under a darker sky", "darker sky"},
		{"longer hair", "a woman, longer hair, red dress", "a woman, longer hair past the waist, red dress", ""},
		{`a sign saying "more tea"`, "a cafe", `a cafe with a sign reading "more tea"`, ""},
		{"taller tree", "a tree", "a towering tree", ""},
	} {
		if got := copiedComparative(c.change, c.before, c.after); got != c.want {
			t.Errorf("%q gave %q, want %q", c.change, got, c.want)
		}
	}
}
