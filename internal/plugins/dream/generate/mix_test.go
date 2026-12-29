package generate

import (
	"math/rand/v2"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
)

// Drawn LoRAs go round: a favourite leads but rests once a card in the deck or the latest results load it.
func TestLoRAsRotate(t *testing.T) {
	t.Parallel()
	catalogue := []string{"top", "fine", "fresh"}
	k := learn.Learnt{Scores: map[string]float64{"lora:top": 3}}
	m := learn.Mix{Judged: map[string]learn.Tally{"lora:top": {Liked: 18, Total: 20}, "lora:fine": {Liked: 6, Total: 10}}}
	draw := func() map[string]int {
		return dreamtest.Draws(1000, func(rng *rand.Rand) string {
			params := map[string]any{}
			learn.Prefer(params, "m", catalogue, k, 0, m, rng)
			return learn.Names(learn.StackOf(params["loras"]))[0]
		})
	}
	fresh := draw()
	if fresh["top"] <= fresh["fine"] || fresh["top"] > 700 || fresh["fine"] == 0 || fresh["fresh"] == 0 {
		t.Errorf("the favourite should lead without winning every time: %v", fresh)
	}
	m.InDeck = map[string]bool{"top": true}
	waiting := draw()
	if waiting["top"] > fresh["top"]/2 {
		t.Errorf("a LoRA waiting in the deck should rest: %v, before %v", waiting, fresh)
	}
	m.InDeck, m.Used, m.Made = nil, map[string]int{"lora:top": 5}, 10
	if used := draw(); used["top"] > fresh["top"]/2 {
		t.Errorf("a LoRA the latest results load should rest: %v, before %v", used, fresh)
	}
	if !m.Overused("top") || m.Overused("fine") {
		t.Error("only a LoRA the latest results load often is overused")
	}
	b := builder{mix: m, learnt: k, rng: dreamtest.Seeded()}
	b.mix.Used = nil
	firsts := map[string]int{}
	for range 200 {
		offered := learn.Names(b.offer("m", append([]string{"other", "last"}, catalogue...), nil))
		if len(offered) != offeredLoRAs || !slices.ContainsFunc(offered, func(name string) bool { return m.Judged["lora:"+name].Total == 0 }) {
			t.Fatalf("an offer should hold %d LoRAs, an untried one among them: %v", offeredLoRAs, offered)
		}
		firsts[offered[0]]++
	}
	if len(firsts) != 5 {
		t.Errorf("no LoRA should be pinned first: %v", firsts)
	}
}
