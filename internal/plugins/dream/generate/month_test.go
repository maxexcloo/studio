package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// month plays cards of a kind through Dream's picks, each made and judged before the next, and answers them with
// what they were made from. A person likes every fourth, which Dream may then follow, and the writer always loads
// the LoRA it favours where it is offered.
func month(t *testing.T, g dreamtest.Shelf, kind string, cards int, liked []taste.Liked) (made []wire.Card, inputs []wire.Inputs) {
	t.Helper()
	s, rng := New(&core.Service{Store: g.DB}), rand.New(rand.NewPCG(7, 7))
	loras := []string{"favourite", "ink", "haze", "grain", "neon", "chalk", "moss", "tin"}
	for n := range cards {
		var c wire.Card
		var draft writer.Writing
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			mix, err := learn.ReadMix(ctx, tx, g.A.ID, kind)
			if err != nil {
				return err
			}
			b := builder{s: s, tx: tx, ctx: ctx, account: g.A, kind: kind, provider: provenance.ProviderRadiance, models: []string{"a", "b"},
				names: map[string]string{"a": "A", "b": "B"}, catalogue: map[string][]string{"a": loras, "b": loras}, available: 3, prompts: liked, mix: mix, draft: &draft, rng: rng,
				steering: taste.Steering{On: true}, count: n, kindCount: n, cards: map[string]capability.Set{"a": {StartFrame: true}, "b": {StartFrame: true}},
				settings: wire.Personal{MixComparisons: 30, Exploration: "balanced", TargetLength: core.AutoLength}}
			b.learnt.Mix = &b.mix
			if c, err = b.continuation(); err != nil || c.Prompt != "" {
				return err
			}
			turns, err := b.turns(func(string) bool { return false })
			if err != nil {
				return err
			}
			for _, next := range turns {
				if c, err = next(); err != nil || c.Prompt != "" {
					return err
				}
			}
			return nil
		})
		if c.Prompt == "" {
			t.Fatalf("card %d: nothing to make", n)
		}
		var in wire.Inputs
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			t.Fatal(err)
		}
		if len(in.Offered) > 0 {
			load := in.Offered[0]
			if slices.Contains(in.Offered, "favourite") {
				load = "favourite"
			}
			in.Params = map[string]any{"loras": []wire.LoRA{{Name: load, Weight: 1}}}
		}
		c = wire.WithInputs(c, in)
		made, inputs = append(made, c), append(inputs, in)
		row := map[string]any{"inputs": string(c.Inputs), "members": max(1, c.Members), "decided_by": "you", "decided_at": time.Now().UnixMilli()}
		if c.SourceID != nil {
			row["source_id"] = *c.SourceID
		}
		card := g.Card(kind, c.Source, "decided", row)
		prompt := fmt.Sprint(kind, " ", n)
		var result int64
		if kind == "video" && c.SourceID == nil {
			result = g.Image(prompt, map[string]any{"kind": "video", "origin": "dream", "model": "a"})
		} else if kind == "video" {
			result = g.Clip(*c.SourceID, map[string]any{"origin": "dream", "prompt": prompt, "model": "a"})
		} else {
			result = g.Image(prompt, map[string]any{"origin": "dream", "model": "a"})
			g.Exec("INSERT INTO media_vectors(media_id,account_id,model,vector) VALUES (?,?,'e',?)", result, g.A.ID, items.EncodeVector(dreamtest.Angled(rng.Float64()*3)))
		}
		if n%4 != 0 {
			g.Choose(card, result, "pass")
			continue
		}
		g.Choose(card, result, "like")
		g.Exec("UPDATE media SET verdict='star' WHERE id=?", result)
		if kind == "image" {
			liked = append(liked, taste.Liked{ID: result, Prompt: prompt})
		}
	}
	return made, inputs
}

// Over a month of pictures, every card is a new idea, a like is followed once until all have been, what a like
// brings is no other go at it, no LoRA leads whichever the writer favours, and most cards have none.
func TestAMonthOfPicturesKeepsMovingOn(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	var liked []taste.Liked
	for i := range 150 {
		prompt := fmt.Sprint("like ", i)
		id := g.Image(prompt, dreamtest.Star)
		g.Exec("INSERT INTO media_vectors(media_id,account_id,model,vector) VALUES (?,?,'e',?)", id, g.A.ID, items.EncodeVector(dreamtest.Angled(float64(i)/50)))
		liked = append(liked, taste.Liked{ID: id, Prompt: prompt})
	}
	made, inputs := month(t, g, "image", 200, liked)
	followed, loaded := map[string]int{}, map[string]int{}
	compared, results, withLoRA := 0, 0, 0
	for i, c := range made {
		in := inputs[i]
		if c.SourceID != nil {
			t.Fatalf("card %d is made from a picture they have: %+v", i, c)
		}
		if c.Source != "explore" {
			followed[in.Likes[0]]++
		}
		results += max(1, c.Members)
		if c.Source == "comparison" {
			compared += c.Members
		}
		names := learn.Names(learn.StackOf(in.Params["loras"]))
		for _, side := range in.Sides {
			names = append(names, learn.Names(learn.StackOf(side.Params["loras"]))...)
		}
		slices.Sort(names)
		if names = slices.Compact(names); len(names) > 0 {
			withLoRA++
		}
		for _, name := range names {
			loaded[name]++
		}
	}
	for like, times := range followed {
		if times > 1 {
			t.Errorf("%q was followed %d times while others waited", like, times)
		}
	}
	if share := compared * 100 / results; share < 20 || share > 40 {
		t.Errorf("comparisons are %d%% of pictures, want about 30%%", share)
	}
	if withLoRA == 0 || withLoRA*2 > len(made) {
		t.Errorf("%d of %d cards load a LoRA", withLoRA, len(made))
	}
	for name, times := range loaded {
		if times*4 > withLoRA {
			t.Errorf("%s is on %d of %d LoRA cards", name, times, withLoRA)
		}
	}
	if len(followed)*2 < len(made) {
		t.Errorf("only %d likes were followed", len(followed))
	}
}

// Over a month of clips, a picture gets one, and at most one clip in eight continues another.
func TestAMonthOfClipsAnimatesEachPictureOnce(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	for i := range 100 {
		first := g.Image(fmt.Sprint("picture ", i), dreamtest.Star)
		// An edit of a picture counts as that picture.
		g.Image(fmt.Sprint("edit of ", i), map[string]any{"verdict": "star", "parent_id": first})
	}
	made, _ := month(t, g, "video", 90, nil)
	pictures, last := map[int64]bool{}, -continuedEvery
	for i, c := range made {
		switch c.Source {
		case "extend":
			if i-last < continuedEvery {
				t.Errorf("clips %d and %d both continue another", last, i)
			}
			last = i
		case "animate":
			// Each picture was added just before its edit.
			if line := (*c.SourceID + 1) / 2; pictures[line] {
				t.Errorf("clip %d animates a picture again", i)
			} else {
				pictures[line] = true
			}
		case "explore":
			// It opens on a scene of its own.
		default:
			t.Errorf("clip %d is a %s", i, c.Source)
		}
	}
	if last < 0 || len(pictures)*2 < len(made) {
		t.Errorf("%d of %d clips animate a picture, and the last to continue one was %d", len(pictures), len(made), last)
	}
}
