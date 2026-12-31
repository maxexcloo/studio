package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
)

const (
	keeperClimbs = "a lighthouse keeper in a yellow coat climbs the spiral stair with a lantern"
	keeperLights = "a lighthouse keeper in a yellow coat lights the great lamp with a lantern"
)

// recentChatsOf are what Chat offers while the account's recent chats are ids.
func recentChatsOf(ids ...string) *domains.Core {
	var chats domainstest.Chats
	for _, id := range ids {
		chats.Kept = append(chats.Kept, domains.Conversation{ID: id})
	}
	return domains.New(domains.Offers{Chats: chats})
}

// drafting drafts a clip with draft on a model that starts and ends on a picture.
func drafting(g dreamtest.Shelf, studio *domains.Core, draft func(b builder) (wire.Card, error)) (c wire.Card, in wire.Inputs) {
	g.T.Helper()
	g.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
		c, err = draft(builder{s: New(&core.Service{Store: g.DB, Core: studio}), tx: tx, ctx: ctx, account: g.A, kind: "video", models: []string{"keys"},
			cards: map[string]capability.Set{"keys": {StartFrame: true, EndFrame: true}}, steering: taste.Steering{On: true}, rng: dreamtest.Seeded()})
		return err
	})
	_ = json.Unmarshal(c.Inputs, &in)
	return c, in
}

func single(b builder) (wire.Card, error) {
	bases, err := b.chatBases()
	if err != nil {
		return wire.Card{}, err
	}
	return b.animating(bases, " in a recent chat")
}

func TestClipsStartFromLikedImagesOfRecentChats(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	picture := g.Image(keeperClimbs, dreamtest.InChat("recent", nil))
	g.Image("a composed pier", dreamtest.Star)
	g.Image("an older chat's quay", dreamtest.InChat("older", nil))
	g.Image("left as made", dreamtest.InChat("recent", map[string]any{"verdict": "neutral"}))
	for name, core := range map[string]*domains.Core{"no domains": nil, "Chat is off": {}, "no recent chat": recentChatsOf()} {
		if c, _ := drafting(g, core, builder.chatted); c.Prompt != "" {
			t.Errorf("%s: made a clip from a chat: %+v", name, c)
		}
	}
	c, in := drafting(g, recentChatsOf("recent"), builder.chatted)
	if c.Source != "animate" || c.SourceID == nil || *c.SourceID != picture || c.Clip.Opening != picture || !slices.Equal(in.References, []int64{picture}) ||
		c.Reason != "Animating an image you liked in a recent chat" {
		t.Fatalf("want the recent chat's liked image animated: %+v %+v", c, in)
	}
	g.Clip(picture, nil)
	if c, _ := drafting(g, recentChatsOf("recent"), single); c.Prompt != "" {
		t.Errorf("an animated picture was used again: %+v", c)
	}
}

func TestImageWritersAreToldOfTheChat(t *testing.T) {
	t.Parallel()
	const said = "Then the storm breaks over a lantern"
	reply := `{"prompt":"A brass lantern swings on a pier as rain sweeps in."}`
	for name, c := range map[string]struct {
		card  wire.Card
		draft writer.Writing
	}{
		"taste": {wire.Card{Source: "taste"}, writer.Writing{Template: "a lantern", Basis: "a lantern"}},
		"steer": {wire.Card{Source: "steer"}, writer.Writing{Template: "a lantern", Basis: "a lantern"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			services, a, sent := dreamtest.FakeChat(t, "resident", reply)
			s := New(&core.Service{Services: services})
			s.Core = dreamtest.ChatOrigin()
			g := dreamtest.Shelf{T: t, DB: s.Store, A: a}
			id := g.Image("a lantern", dreamtest.InChat("c", nil))
			c.card.Inputs = json.RawMessage(`{}`)
			c.card.Kind, c.card.Prompt, c.card.Members, c.card.SourceID = "image", "a lantern", 1, &id
			c.draft.Kind, c.draft.Model, c.draft.Source, c.draft.Origin = "image", "m", "a lantern", id
			if err := s.writeCard(t.Context(), a, &c.card, c.draft); err != nil || len(*sent) == 0 || !strings.Contains((*sent)[0], said) {
				t.Fatalf("the writer wasn't told of the chat: %v\n%v", err, *sent)
			}
		})
	}
}
