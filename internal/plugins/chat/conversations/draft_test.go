package conversations

import (
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

func TestThreadsOpenedMidReplyGetTheDraftSoFar(t *testing.T) {
	t.Parallel()
	s := newService(assistant.New(plugin.Services{Publish: func(int64, string, any) error { return nil }}))
	c := wire.Conversation{ID: "c1", Turn: "t1"}
	s.Stream(1, c, ThinkingStreamed, "Greet ")
	s.Stream(1, c, ReplyStreamed, "Hel")
	s.Stream(1, c, ReplyStreamed, "lo")
	if got := s.draftOf("c1"); got == nil || *got != (wire.Draft{Turn: "t1", Text: "Hello", Thinking: "Greet "}) {
		t.Fatalf("draft = %+v", got)
	}
	s.Stream(1, wire.Conversation{ID: "c1", Turn: "t2"}, ReplyStreamed, "New")
	if got := s.draftOf("c1"); got == nil || got.Text != "New" {
		t.Fatalf("a new turn's draft = %+v", got)
	}
	if s.draftOf("c2") != nil {
		t.Fatal("a quiet conversation has a draft")
	}
}
