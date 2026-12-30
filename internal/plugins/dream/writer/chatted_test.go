package writer

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
)

// A clip opening on a chat's item is a next moment of that chat.
func TestAChatLeadsItsClips(t *testing.T) {
	t.Parallel()
	for name, origin := range map[string]string{"a chat": "chat", "no chat": "composer"} {
		services, a, sent := dreamtest.FakeChat(t, "resident", dreamtest.H3Reply)
		s := New(&core.Service{Services: services})
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		s.Core = dreamtest.ChatOrigin()
		g := dreamtest.Shelf{T: t, DB: s.Store, A: a}
		first := g.Image("a lantern", map[string]any{"origin": origin, "origin_ref": "c"})
		c := wire.WithInputs(wire.Card{Kind: "video", Source: "animate", Prompt: "a lantern", Clip: wire.ClipWriting{Opening: first}}, wire.Inputs{Model: "h3"})
		cards := map[string]capability.Set{"h3": {Kind: "video", Audio: true, Length: &capability.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
		if err := s.WriteClip(t.Context(), a, &c, cards, 8, "off"); err != nil {
			t.Fatal(name, err)
		}
		if led := origin == "chat"; strings.Contains((*sent)[0], "leads this clip") != led {
			t.Errorf("%s: whether the chat leads should be %v", name, led)
		}
	}
}

// A clip that joins two images of a chat reads the chat up to the second.
func TestAJoinedClipReadsTheChatUpToItsEnd(t *testing.T) {
	t.Parallel()
	services, a, sent := dreamtest.FakeChat(t, "resident", dreamtest.H3Reply)
	s := New(&core.Service{Services: services})
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	s.Core = dreamtest.ChatOrigin()
	g := dreamtest.Shelf{T: t, DB: s.Store, A: a}
	first, second := g.Image("the stair", dreamtest.InChat("c", nil)), g.Image("the lamp", dreamtest.InChat("c", nil))
	c := wire.WithInputs(wire.Card{Kind: "video", Source: "animate", Prompt: "the lamp", Clip: wire.ClipWriting{Opening: first, Closing: second}}, wire.Inputs{Model: "h3"})
	_ = s.WriteClip(t.Context(), a, &c, map[string]capability.Set{"h3": {Kind: "video"}}, 5, "off")
	if len(*sent) == 0 || !strings.Contains((*sent)[0], "breaks over the lamp") {
		t.Fatalf("the writer wasn't given the chat that led to the closing image: %v", *sent)
	}
}
