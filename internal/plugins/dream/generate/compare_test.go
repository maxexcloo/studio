package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"reflect"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A comparison is a new idea from a like: of no picture the person has, for its writer to write, its sides one
// thing apart.
func TestAComparisonIsOfANewIdea(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	var liked []taste.Liked
	for _, prompt := range []string{"a lantern", "a pier", "a gum tree"} {
		liked = append(liked, taste.Liked{ID: g.Image(prompt, dreamtest.Star), Prompt: prompt})
	}
	axes := map[string]bool{}
	for range 40 {
		var draft writer.Writing
		var c wire.Card
		g.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
			b := builder{tx: tx, ctx: ctx, account: g.A, kind: "image", provider: provenance.ProviderRadiance, models: []string{"a", "b"}, names: map[string]string{"a": "A", "b": "B"},
				catalogue: map[string][]string{"a": {"ink"}, "b": {"ink"}}, prompts: liked, available: 2, draft: &draft, rng: dreamtest.Seeded()}
			c, err = b.comparison()
			return err
		})
		var in wire.Inputs
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			t.Fatal(err)
		}
		if c.Source != "comparison" || c.SourceID != nil || c.Members != 2 || len(in.Sides) != 2 || len(in.Prompts) != 0 || draft.Template == "" {
			t.Fatalf("not a pair of a new idea: %+v, %+v", c, draft)
		}
		if len(in.Likes) != 1 {
			t.Fatalf("follows %v", in.Likes)
		}
		if n := learn.Differences(in.Sides[0], in.Sides[1], nil); n != 1 {
			t.Errorf("sides %+v are %d things apart", in.Sides, n)
		}
		if c.Axis != "model" && !slices.Equal(draft.LoRAs, []string{"ink"}) || len(draft.Offered)+len(in.Offered) != 0 {
			t.Errorf("a %s comparison's writer is told of %v and offered %v", c.Axis, draft.LoRAs, draft.Offered)
		}
		axes[c.Axis] = true
	}
	if len(axes) < 2 {
		t.Errorf("only %v were compared", axes)
	}
}

// What every side keeps is the card's own setting, which its writer may still change, and a side holds only what
// sets it apart.
func TestSidesHoldOnlyWhatSetsThemApart(t *testing.T) {
	t.Parallel()
	side := func(guidance float64) wire.Side {
		return wire.Side{Model: "a", Params: map[string]any{"size": "1024x1024", "guidance_scale": guidance}}
	}
	sides, params := apart(map[string]any{"size": "1024x1024", "guidance_scale": 4., "target": "wide"}, []wire.Side{side(3), side(5)})
	if !reflect.DeepEqual(params, map[string]any{"size": "1024x1024", "target": "wide"}) {
		t.Errorf("the card keeps %v", params)
	}
	for i, guidance := range []float64{3, 5} {
		if !reflect.DeepEqual(sides[i].Params, map[string]any{"guidance_scale": guidance}) {
			t.Errorf("side %d holds %v", i, sides[i].Params)
		}
	}
}
