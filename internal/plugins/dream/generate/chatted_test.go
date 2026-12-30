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

func joined(b builder) (wire.Card, error) {
	bases, err := b.chatBases()
	if err != nil {
		return wire.Card{}, err
	}
	return b.sequence(bases)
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

func TestAClipJoinsTwoImagesOfOneChat(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		second func(g dreamtest.Shelf, first int64) int64
		want   bool
	}{
		"another scene of the same character": {func(g dreamtest.Shelf, _ int64) int64 { return g.Image(keeperLights, dreamtest.InChat("c", nil)) }, false},
		"another scene of the same set": {func(g dreamtest.Shelf, first int64) int64 {
			set := g.Add("sets", map[string]any{"origin": "chat", "created_at": 0})
			g.Exec("UPDATE media SET set_id=? WHERE id=?", set, first)
			return g.Image(keeperLights, dreamtest.InChat("c", map[string]any{"set_id": set}))
		}, false},
		"one made with it as a reference": {func(g dreamtest.Shelf, first int64) int64 {
			return g.Image(keeperLights, dreamtest.InChat("c", map[string]any{"job_id": g.Job("image", "done", first, 0)}))
		}, true},
		"one made from it after another scene": {func(g dreamtest.Shelf, first int64) int64 {
			g.Image(keeperLights, dreamtest.InChat("c", nil))
			return g.Image("dawn", dreamtest.InChat("c", map[string]any{"parent_id": first}))
		}, true},
		"one made from it": {func(g dreamtest.Shelf, first int64) int64 {
			return g.Image("dawn", dreamtest.InChat("c", map[string]any{"parent_id": first}))
		}, true},
		"another subject": {func(g dreamtest.Shelf, _ int64) int64 {
			return g.Image("a tram crosses an empty market square at noon", dreamtest.InChat("c", nil))
		}, false},
		"the same prompt": {func(g dreamtest.Shelf, first int64) int64 {
			return g.Image(keeperClimbs, dreamtest.InChat("c", map[string]any{"parent_id": first}))
		}, false},
		"another chat's": {func(g dreamtest.Shelf, first int64) int64 {
			return g.Image(keeperLights, dreamtest.InChat("d", map[string]any{"parent_id": first}))
		}, false},
		"another shape": {func(g dreamtest.Shelf, first int64) int64 {
			return g.Image(keeperLights, dreamtest.InChat("c", map[string]any{"parent_id": first, "width": 2}))
		}, false},
		"one animated once": {func(g dreamtest.Shelf, first int64) int64 {
			id := g.Image(keeperLights, dreamtest.InChat("c", map[string]any{"parent_id": first}))
			g.Clip(id, nil)
			return id
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := dreamtest.NewShelf(t)
			first := g.Image(keeperClimbs, dreamtest.InChat("c", nil))
			second := c.second(g, first)
			got, in := drafting(g, recentChatsOf("c", "d"), joined)
			if !c.want {
				if got.Prompt != "" {
					t.Fatalf("joined unrelated images: %+v", got)
				}
				return
			}
			if got.SourceID == nil || *got.SourceID != first || in.SourceID != first || got.Clip.Opening != first || got.Clip.Closing != second || !slices.Equal(in.References, []int64{first, second}) ||
				!slices.Equal(in.Roles, []string{"start", "end"}) || !strings.Contains(got.Reason, "recent chat") {
				t.Fatalf("want a clip from %d to %d: %+v %+v", first, second, got, in)
			}
		})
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
		"revisit": {wire.Card{Source: "revisit"}, writer.Writing{Mode: "revisit"}},
		"change":  {wire.Card{Source: "change"}, writer.Writing{Change: "Another time of day.", Mode: "edit"}},
		"series":  {wire.Card{Source: "series"}, writer.Writing{Mode: "recreate"}},
		"taste":   {wire.Card{Source: "taste"}, writer.Writing{Template: "a lantern", Basis: "a lantern"}},
		"steer":   {wire.Card{Source: "steer"}, writer.Writing{Template: "a lantern", Basis: "a lantern"}},
		"love":    {wire.Card{Source: "love"}, writer.Writing{}},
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
			var err error
			if name == "love" {
				err = s.WriteLovePrompts(t.Context(), a, &c.card, []string{"m"}, taste.Steering{})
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
	g := dreamtest.NewShelf(t)
	picture := g.Image("a lantern", dreamtest.Star)
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		var draft writer.Writing
		b := builder{s: New(&core.Service{Store: g.DB}), tx: tx, ctx: ctx, account: g.A, kind: "image", models: []string{"m"}, available: writer.SeriesLength,
			settings: wire.Personal{MixExisting: 1}, steering: taste.Steering{On: true}, rng: dreamtest.Seeded(), draft: &draft}
		for name, make := range map[string]func() (wire.Card, error){
			"revisit": func() (wire.Card, error) { b.kindCount = 0; return b.existing() },
			"series":  func() (wire.Card, error) { b.kindCount = 49; return b.series() },
		} {
			draft = writer.Writing{}
			if c, err := make(); err != nil || c.Source != name || draft.Origin != picture {
				t.Errorf("%s: drafted %+v from %d: %v", name, c, draft.Origin, err)
			}
		}
		return nil
	})
}
