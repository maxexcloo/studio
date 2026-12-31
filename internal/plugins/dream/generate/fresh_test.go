package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// What Taste never wants rules out an image by its caption or tags as by its prompt.
func TestNeverRulesOutWhatAnImageShows(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	allowed := g.Image("a lantern", nil)
	g.Image("a clown", nil)
	g.Image("a circus", map[string]any{"caption": "A clown waves."})
	g.Image("a tent", map[string]any{"tags": `["clown"]`})
	g.Image("", map[string]any{"verdict": "star", "origin": "reddit", "caption": "A clown waves."})
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		bases, err := learn.LikedBases(ctx, tx, g.A.ID, 20)
		got := builder{steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clown", Never: true}}}}}.usable(bases)
		if len(bases) != 5 || len(got) != 1 || got[0].ID != allowed {
			t.Errorf("of %d bases, usable %+v", len(bases), got)
		}
		return err
	})
}

// Two drafts of one picture are one to remake: a standing remake of either stands for both. A clip from a
// quick model is remade only with Draft First, and one from a full model never.
func TestDraftsOfOnePictureAreRemadeOnce(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		source, status string
		first, quick   bool
		remade         bool
	}{
		"no remake yet":      {"animate", "decided", true, true, true},
		"a remake":           {"remaster", "decided", true, true, false},
		"a withdrawn remake": {"remaster", "withdrawn", true, true, true},
		"a full model's":     {"animate", "decided", true, false, false},
		"without the switch": {"animate", "decided", false, true, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := dreamtest.NewShelf(t)
			picture := g.Image("a lantern", dreamtest.Star)
			first := g.Clip(picture, map[string]any{"width": 832, "height": 480})
			second := g.Clip(picture, map[string]any{"width": 832, "height": 480})
			g.Choose(g.Card("video", "animate", "decided", map[string]any{"decided_at": time.Now().UnixMilli()}), second, "like")
			g.Card("video", c.source, c.status, map[string]any{"source_id": first})
			g.Read(func(ctx context.Context, tx *sql.Tx) error {
				b := builder{tx: tx, ctx: ctx, account: g.A, kind: "video", provider: provenance.ProviderRadiance, models: []string{"full"}, settings: wire.Personal{DraftFirst: c.first}, draft: &writer.Writing{},
					cards: map[string]capability.Set{"full": {StartFrame: true}}, shapes: map[string]requests.Shape{"m": {Width: 832, Height: 480, Quick: c.quick}, "full": {Rank: 2, Width: 832, Height: 480}}}
				again, err := b.remaster()
				if (again.SourceID != nil) != c.remade {
					t.Errorf("remade: %t", again.SourceID != nil)
				}
				return err
			})
		})
	}
}

// Dream continues at most one clip in eight, and leaves one alone for a while once it couldn't write on.
func TestContinuationsAreFew(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	clip := g.Clip(g.Image("a lantern", dreamtest.Star), nil)
	g.Choose(g.Card("video", "animate", "decided", map[string]any{"decided_at": time.Now().UnixMilli()}), clip, "keep")
	s := New(&core.Service{Store: g.DB})
	continued := func() (yes bool) {
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			b := builder{s: s, tx: tx, ctx: ctx, account: g.A, kind: "video", provider: provenance.ProviderRadiance, models: []string{"m"},
				settings: wire.Personal{TargetLength: core.AutoLength}, cards: map[string]capability.Set{"m": {StartFrame: true}}}
			c, err := b.continuation()
			yes = c.SourceID != nil
			return err
		})
		return yes
	}
	if !continued() {
		t.Fatal("a kept clip should be continued")
	}
	g.Card("video", "extend", "pending", nil)
	for range continuedEvery - 1 {
		if continued() {
			t.Fatal("a clip was continued too soon after another")
		}
		g.Card("video", "animate", "pending", nil)
	}
	if !continued() {
		t.Fatal("after seven other clips, the kept one should be continued")
	}
	s.uncontinued.Store(clip, time.Now().Add(continueRest))
	if continued() {
		t.Fatal("a clip whose continuation couldn't be written came back at once")
	}
}

// Taste ideas go round every liked prompt, past the best liked, before repeating the least used,
// whichever of Dream's cards used it.
func TestTheBasisGoesRoundEverythingLiked(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	prompts := make([]taste.Liked, likedPool+100)
	for i := range prompts {
		prompts[i].Prompt = fmt.Sprint("prompt ", i)
	}
	basis := func(prompts []taste.Liked) (got string) {
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			follows, err := builder{tx: tx, ctx: ctx, account: g.A, prompts: prompts, rng: dreamtest.Seeded()}.basis()
			got = follows.Prompt
			return err
		})
		return got
	}
	deep := false
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		b := builder{tx: tx, ctx: ctx, account: g.A, prompts: prompts, rng: dreamtest.Seeded()}
		for range 60 {
			got, err := b.basis()
			if err != nil {
				return err
			}
			deep = deep || slices.ContainsFunc(prompts[likedPool:], func(l taste.Liked) bool { return l.Prompt == got.Prompt })
		}
		return nil
	})
	if !deep {
		t.Error("no basis came from past the best liked")
	}
	likes := func(prompt string) map[string]any {
		raw, _ := json.Marshal(wire.Inputs{Likes: []string{prompt}})
		return map[string]any{"inputs": string(raw)}
	}
	g.Card("image", "revisit", "decided", likes("prompt 0"))
	g.Card("video", "animate", "decided", map[string]any{"source_id": g.Image("prompt 1", nil)})
	g.Card("image", "explore", "decided", likes("prompt 2"))
	if got := basis(prompts[:3]); got != "prompt 2" {
		t.Errorf("basis %q, want the one no card built on", got)
	}
	g.Card("image", "taste", "decided", likes("prompt 2"))
	g.Card("image", "taste", "decided", likes("prompt 0"))
	if got := basis(prompts[:3]); got != "prompt 1" {
		t.Errorf("basis %q, want the least used, longest ago", got)
	}
}
