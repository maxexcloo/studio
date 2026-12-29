package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	keeperClimbs = "a lighthouse keeper in a yellow coat climbs the spiral stair with a lantern"
	keeperLights = "a lighthouse keeper in a yellow coat lights the great lamp with a lantern"
)

// recentChatsOf are what Chat offers while the account's recent chats are ids.
func recentChatsOf(ids ...string) *plugin.Chats {
	return &plugin.Chats{RecentConversations: func(context.Context, *sql.Tx, int64, int64, int) (out []plugin.Conversation, err error) {
		for _, id := range ids {
			out = append(out, plugin.Conversation{ID: id})
		}
		return out, nil
	}}
}

func inChat(chat string, more map[string]any) map[string]any {
	return with(map[string]any{"origin": "chat", "origin_ref": chat, "verdict": "star"}, more)
}

// drafting drafts a clip with draft on a model that starts and ends on a picture.
func (g shelf) drafting(chats *plugin.Chats, draft func(b builder) (card, error)) (c card, in inputs) {
	g.t.Helper()
	g.read(func(ctx context.Context, tx *sql.Tx) (err error) {
		c, err = draft(builder{s: &service{Store: g.db, Chats: chats}, tx: tx, ctx: ctx, account: g.a, kind: "video", models: []string{"keys"},
			cards: map[string]queue.Capabilities{"keys": {StartFrame: true, EndFrame: true}}, steering: taste.Steering{On: true}, rng: seeded()})
		return err
	})
	_ = json.Unmarshal(c.Inputs, &in)
	return c, in
}

func single(b builder) (card, error) {
	bases, err := b.chatBases()
	if err != nil {
		return card{}, err
	}
	return b.animating(bases, " in a recent chat")
}

func joined(b builder) (card, error) {
	bases, err := b.chatBases()
	if err != nil {
		return card{}, err
	}
	return b.sequence(bases)
}

func TestClipsStartFromLikedImagesOfRecentChats(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	picture := g.image(keeperClimbs, inChat("recent", nil))
	g.image("a composed pier", star)
	g.image("an older chat's quay", inChat("older", nil))
	g.image("left as made", inChat("recent", map[string]any{"verdict": "neutral"}))
	for name, chats := range map[string]*plugin.Chats{"no plugin": nil, "Chat is off": {}, "no recent chat": recentChatsOf()} {
		if c, _ := g.drafting(chats, builder.chatted); c.Prompt != "" {
			t.Errorf("%s: made a clip from a chat: %+v", name, c)
		}
	}
	c, in := g.drafting(recentChatsOf("recent"), builder.chatted)
	if c.Source != "animate" || c.SourceID == nil || *c.SourceID != picture || c.clip.opening != picture || !slices.Equal(in.References, []int64{picture}) ||
		c.Reason != "Animating an image you liked in a recent chat" {
		t.Fatalf("want the recent chat's liked image animated: %+v %+v", c, in)
	}
	g.clip(picture, nil)
	if c, _ := g.drafting(recentChatsOf("recent"), single); c.Prompt != "" {
		t.Errorf("an animated picture was used again: %+v", c)
	}
}

func TestAClipJoinsTwoImagesOfOneChat(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		second func(g shelf, first int64) int64
		want   bool
	}{
		"the next image": {func(g shelf, _ int64) int64 { return g.image(keeperLights, inChat("c", nil)) }, true},
		"one made from it": {func(g shelf, first int64) int64 {
			return g.image("dawn", inChat("c", map[string]any{"parent_id": first}))
		}, true},
		"another subject": {func(g shelf, _ int64) int64 {
			return g.image("a tram crosses an empty market square at noon", inChat("c", nil))
		}, false},
		"the same prompt": {func(g shelf, _ int64) int64 { return g.image(keeperClimbs, inChat("c", nil)) }, false},
		"another chat's":  {func(g shelf, _ int64) int64 { return g.image(keeperLights, inChat("d", nil)) }, false},
		"another shape":   {func(g shelf, _ int64) int64 { return g.image(keeperLights, inChat("c", map[string]any{"width": 2})) }, false},
		"one animated once": {func(g shelf, _ int64) int64 {
			id := g.image(keeperLights, inChat("c", nil))
			g.clip(id, nil)
			return id
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := newShelf(t)
			first := g.image(keeperClimbs, inChat("c", nil))
			second := c.second(g, first)
			got, in := g.drafting(recentChatsOf("c", "d"), joined)
			if !c.want {
				if got.Prompt != "" {
					t.Fatalf("joined unrelated images: %+v", got)
				}
				return
			}
			if got.clip.opening != first || got.clip.closing != second || !slices.Equal(in.References, []int64{first, second}) ||
				!slices.Equal(in.Roles, []string{"start", "end"}) || !strings.Contains(got.Reason, "recent chat") {
				t.Fatalf("want a clip from %d to %d: %+v %+v", first, second, got, in)
			}
		})
	}
}

// chatOrigin has Chat say an item made in a chat was followed by a request.
func chatOrigin(s *service) {
	s.Chats = &plugin.Chats{Origin: func(_ context.Context, _ int64, _, origin store.Media) []string {
		if origin.Origin != "chat" {
			return nil
		}
		return []string{plugin.ChatFollowed + "Then the storm breaks over " + origin.Prompt}
	}}
}

func TestImageWritersAreToldOfTheChat(t *testing.T) {
	t.Parallel()
	const said = "Then the storm breaks over a lantern"
	reply := `{"prompt":"A brass lantern swings on a pier as rain sweeps in."}`
	for name, c := range map[string]struct {
		card  card
		draft writing
	}{
		"revisit": {card{Source: "revisit"}, writing{change: "Another moment.", mode: "revisit"}},
		"change":  {card{Source: "change"}, writing{change: "Another time of day.", mode: "edit"}},
		"series":  {withInputs(card{Source: "series"}, inputs{Prompts: []string{"first"}}), writing{shots: []string{"Move to a pier."}, mode: "recreate"}},
		"taste":   {card{Source: "taste"}, writing{template: "a lantern", basis: "a lantern"}},
		"steer":   {card{Source: "steer"}, writing{template: "a lantern", basis: "a lantern"}},
		"love":    {card{Source: "love"}, writing{}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, sent := fakeChat(t, "resident", reply)
			chatOrigin(s)
			g := shelf{t, s.Store, a}
			id := g.image("a lantern", inChat("c", nil))
			c.card.Kind, c.card.Prompt, c.card.Members, c.card.SourceID = "image", "a lantern", 1, &id
			c.draft.kind, c.draft.model, c.draft.source, c.draft.origin = "image", "m", "a lantern", id
			var err error
			if name == "love" {
				err = s.writeLovePrompts(t.Context(), a, &c.card, []string{"m"}, taste.Steering{})
			} else {
				err = s.writeCard(t.Context(), a, &c.card, c.draft)
			}
			if err != nil || len(*sent) == 0 || !strings.Contains((*sent)[0], said) {
				t.Fatalf("the writer wasn't told of the chat: %v\n%v", err, *sent)
			}
		})
	}
}

// Drafts name the item they build on, whose context the writer is given.
func TestDraftsNameWhatTheyBuildOn(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	picture := g.image("a lantern", star)
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		var draft writing
		b := builder{s: &service{Store: g.db}, tx: tx, ctx: ctx, account: g.a, kind: "image", models: []string{"m"}, available: seriesLength,
			settings: personal{MixExisting: 1}, steering: taste.Steering{On: true}, rng: seeded(), draft: &draft}
		for name, make := range map[string]func() (card, error){
			"revisit": func() (card, error) { b.kindCount = 0; return b.existing() },
			"series":  func() (card, error) { b.kindCount = 49; return b.series() },
		} {
			draft = writing{}
			if c, err := make(); err != nil || c.Source != name || draft.origin != picture {
				t.Errorf("%s: drafted %+v from %d: %v", name, c, draft.origin, err)
			}
		}
		return nil
	})
}

func TestAChatsDirectionReplacesTheDrawnStory(t *testing.T) {
	t.Parallel()
	for name, origin := range map[string]string{"a chat": "chat", "no chat": "composer"} {
		s, a, sent := fakeChat(t, "resident", h3Reply)
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		chatOrigin(s)
		g := shelf{t, s.Store, a}
		first := g.image("a lantern", map[string]any{"origin": origin, "origin_ref": "c"})
		c := withInputs(card{Kind: "video", Source: "animate", Prompt: "a lantern", clip: clipWriting{opening: first}}, inputs{Model: "h3"})
		cards := map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true, Length: &queue.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
		if err := s.writeClip(t.Context(), a, &c, cards, 8, "off"); err != nil {
			t.Fatal(name, err)
		}
		var in struct{ Motion motion.Plan }
		_ = json.Unmarshal(c.Inputs, &in)
		led := origin == "chat"
		if (in.Motion.Story == "") != led || strings.Contains((*sent)[0], "leads this clip") != led || in.Motion.Energy == "" {
			t.Errorf("%s: plan %+v", name, in.Motion)
		}
	}
}

// A clip that joins two images of a chat reads the chat up to the second.
func TestAJoinedClipReadsTheChatUpToItsEnd(t *testing.T) {
	t.Parallel()
	s, a, sent := fakeChat(t, "resident", h3Reply)
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	chatOrigin(s)
	g := shelf{t, s.Store, a}
	first, second := g.image("the stair", inChat("c", nil)), g.image("the lamp", inChat("c", nil))
	c := withInputs(card{Kind: "video", Source: "animate", Prompt: "the lamp", clip: clipWriting{opening: first, closing: second}}, inputs{Model: "h3"})
	_ = s.writeClip(t.Context(), a, &c, map[string]queue.Capabilities{"h3": {Kind: "video"}}, 5, "off")
	if len(*sent) == 0 || !strings.Contains((*sent)[0], "breaks over the lamp") {
		t.Fatalf("the writer wasn't given the chat that led to the closing image: %v", *sent)
	}
}
