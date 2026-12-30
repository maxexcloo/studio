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
		bases, err := learn.LikedBases(ctx, tx, g.A.ID, "image", "animate", 20, true)
		got := builder{steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clown", Never: true}}}}}.usable(bases)
		if len(bases) != 5 || len(got) != 1 || got[0].ID != allowed {
			t.Errorf("of %d bases, usable %+v", len(bases), got)
		}
		return err
	})
}

// Two clips of one picture are one to remaster or compare: a card for either stands for both.
func TestClipsOfOnePictureAreRemadeOnce(t *testing.T) {
	t.Parallel()
	month := time.Now().Add(-learn.RetakeRest - time.Hour).UnixMilli()
	for name, c := range map[string]struct {
		source, status       string
		at                   int64
		remastered, compared bool
	}{
		"no card":                 {"animate", "decided", 1, true, true},
		"a remaster":              {"remaster", "decided", 0, false, false},
		"an old remaster":         {"remaster", "decided", month, false, true},
		"a withdrawn remaster":    {"remaster", "withdrawn", 0, true, true},
		"a comparison":            {"comparison", "ready", 0, false, false},
		"an old comparison":       {"comparison", "decided", month, true, true},
		"a love pair":             {"love", "pending", 0, false, false},
		"an old love pair":        {"love", "decided", month, true, true},
		"a love pair that failed": {"love", "failed", 0, true, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := dreamtest.NewShelf(t)
			picture := g.Image("a lantern", dreamtest.Star)
			first := g.Clip(picture, map[string]any{"verdict": "star", "width": 832, "height": 480})
			second := g.Clip(picture, map[string]any{"verdict": "star", "width": 832, "height": 480})
			at := c.at
			if at == 0 {
				at = time.Now().UnixMilli()
			}
			g.Card("video", c.source, c.status, map[string]any{"source_id": first, "created_at": at})
			g.Read(func(ctx context.Context, tx *sql.Tx) error {
				b := builder{tx: tx, ctx: ctx, account: g.A, kind: "video", provider: provenance.ProviderRadiance, models: []string{"full"},
					cards: map[string]capability.Set{"full": {StartFrame: true}}, shapes: map[string]requests.Shape{"m": {Width: 832, Height: 480}, "full": {Rank: 2, Width: 832, Height: 480}}}
				again, _, err := b.remake(true, second)
				if (again.SourceID != nil) != c.remastered {
					t.Errorf("remastered: %t", again.SourceID != nil)
				}
				return err
			})
			g.Read(func(ctx context.Context, tx *sql.Tx) error {
				got, err := learn.LikedBases(ctx, tx, g.A.ID, "video", "comparison", 100, true)
				if slices.ContainsFunc(got, func(b learn.Base) bool { return b.ID == second }) != c.compared {
					t.Errorf("clips to compare: %v", got)
				}
				return err
			})
		})
	}
}

// Draft First still remakes a draft once its like has grown a love pair.
func TestADraftIsRemadeBesideItsLovePair(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	clip := g.Clip(g.Image("a lantern", dreamtest.Star), map[string]any{"width": 832, "height": 480})
	g.Choose(g.Card("video", "animate", "decided", map[string]any{"decided_at": time.Now().UnixMilli()}), clip, "like")
	g.Card("video", "love", "pending", map[string]any{"source_id": clip})
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		b := builder{tx: tx, ctx: ctx, account: g.A, kind: "video", provider: provenance.ProviderRadiance, models: []string{"full"}, settings: wire.Personal{DraftFirst: true},
			cards: map[string]capability.Set{"full": {StartFrame: true}}, shapes: map[string]requests.Shape{"m": {Width: 832, Height: 480, Quick: true}, "full": {Rank: 2, Width: 832, Height: 480}}}
		c, _, err := b.remake(false, 0)
		if c.SourceID == nil {
			t.Error("the liked draft wasn't remade")
		}
		return err
	})
}

// A continuation takes turns with other clips.
func TestContinuationsTakeTurns(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	clip := g.Clip(g.Image("a lantern", dreamtest.Star), nil)
	g.Choose(g.Card("video", "animate", "decided", map[string]any{"decided_at": time.Now().UnixMilli()}), clip, "keep")
	continued := func() (yes bool) {
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			b := builder{tx: tx, ctx: ctx, account: g.A, kind: "video", provider: provenance.ProviderRadiance, models: []string{"m"},
				settings: wire.Personal{TargetLength: core.AutoLength}, cards: map[string]capability.Set{"m": {StartFrame: true}}}
			c, err := b.pacedContinuation()
			yes = c.SourceID != nil
			return err
		})
		return yes
	}
	if !continued() {
		t.Fatal("a kept clip should be continued")
	}
	g.Card("video", "extend", "pending", nil)
	if continued() {
		t.Fatal("two continuations ran in a row")
	}
	g.Card("video", "animate", "pending", nil)
	if !continued() {
		t.Fatal("after another clip, the kept one should be continued")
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
		g.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
			got, err = builder{tx: tx, ctx: ctx, account: g.A, prompts: prompts, rng: dreamtest.Seeded()}.basis()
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
			deep = deep || slices.ContainsFunc(prompts[likedPool:], func(l taste.Liked) bool { return l.Prompt == got })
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
