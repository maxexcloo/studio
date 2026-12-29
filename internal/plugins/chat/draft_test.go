package chat

import (
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
)

func TestThreadsOpenedMidReplyGetTheDraftSoFar(t *testing.T) {
	t.Parallel()
	s := &service{Service: assistant.New(plugin.Services{Publish: func(int64, string, any) error { return nil }}), drafts: map[string]*draft{}}
	c := Conversation{ID: "c1", Turn: "t1"}
	s.stream(1, c, thinkingStreamed, "Greet ")
	s.stream(1, c, replyStreamed, "Hel")
	s.stream(1, c, replyStreamed, "lo")
	if got := s.draftOf("c1"); got == nil || *got != (draft{Turn: "t1", Text: "Hello", Thinking: "Greet "}) {
		t.Fatalf("draft = %+v", got)
	}
	s.stream(1, Conversation{ID: "c1", Turn: "t2"}, replyStreamed, "New")
	if got := s.draftOf("c1"); got == nil || got.Text != "New" {
		t.Fatalf("a new turn's draft = %+v", got)
	}
	if s.draftOf("c2") != nil {
		t.Fatal("a quiet conversation has a draft")
	}
}
