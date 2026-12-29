package learn

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

// A comparison judged all alike, liked or passed, widens its axis's next one a step, up to
// maxSpread; one with a preference holds it, and a glitch counts for nothing.
func TestUnanimousComparisonsSpreadTheNext(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	for _, c := range []struct {
		name    string
		verdict [][]string
		glitch  bool
		want    int
	}{
		{"unanimous like widens", [][]string{{"like", "like"}}, false, 1},
		{"unanimous pass widens", [][]string{{"pass", "pass"}}, false, 1},
		{"mixed holds", [][]string{{"keep", "pass"}, {"like", "pass"}}, false, 0},
		{"mixed keeps an earlier widening", [][]string{{"keep", "pass"}, {"keep", "keep"}}, false, 1},
		{"glitch ignored", [][]string{{"pass", "pass"}}, true, 0},
		{"bounded", [][]string{{"pass", "pass"}, {"keep", "keep"}, {"pass", "pass"}, {"keep", "keep"}}, false, maxSpread},
	} {
		db, a := dreamtest.DreamStore(t)
		var spread map[string]int
		err := db.Write(ctx, func(tx *sql.Tx) (err error) {
			// Newest first: the first verdict is the latest.
			for i, choices := range c.verdict {
				card := dreamtest.ComparisonCard(t, tx, a.ID, "decided", "cfg:a", int64(i+1)*60000, nil)
				if c.glitch {
					if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET pass_reason='glitch' WHERE id=?", card); err != nil {
						return err
					}
				}
				for _, choice := range choices {
					if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, dreamtest.MediaRow(t, tx, a.ID, nil), choice); err != nil {
						return err
					}
				}
			}
			_, spread, err = SubjectRecords(ctx, tx, a.ID)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if spread["cfg"] != c.want {
			t.Errorf("%s: spread %d, want %d", c.name, spread["cfg"], c.want)
		}
	}
}

// A wider spread puts guidance further from the base, favours a model of another family or kind,
// and favours a LoRA's own comparison over a strength tweak.
func TestSpreadWidensEachAxis(t *testing.T) {
	t.Parallel()
	source := Base{Model: "a", Params: map[string]any{"guidance_scale": 3.0}}
	guidance := func(spread int) string {
		for _, x := range ComparisonAxes(source, []string{"a"}, nil, nil, Learnt{Spread: map[string]int{"cfg": spread}}, dreamtest.Seeded()) {
			if x.Name == "cfg" {
				var out []string
				for _, side := range append(x.sides, derefSide(x.third)...) {
					out = append(out, side.Label)
				}
				slices.Sort(out)
				return fmt.Sprint(out)
			}
		}
		return ""
	}
	if got := guidance(0); got != "[Guidance 2 Guidance 3 Guidance 4]" {
		t.Errorf("no spread: %s", got)
	}
	if got := guidance(1); got != "[Guidance 1.5 Guidance 3 Guidance 5]" {
		t.Errorf("one step: %s", got)
	}
	// The widest leaves out guidance of 1 or less.
	if got := guidance(maxSpread); got != "[Guidance 3 Guidance 6]" {
		t.Errorf("widest: %s", got)
	}

	// The model drawn second, beside the base; the other becomes the optional third.
	drawnFar := func(spread int) int {
		k := Learnt{Families: map[string]string{"a": "flux", "near": "flux", "far": "sdxl"}, Spread: map[string]int{"model": spread}}
		rng, far := dreamtest.Seeded(), 0
		for range 400 {
			for _, x := range ComparisonAxes(Base{Model: "a", Params: map[string]any{}}, []string{"a", "near", "far"}, nil, nil, k, rng) {
				if x.Name == "model" && x.sides[1].Model == "far" {
					far++
				}
			}
		}
		return far
	}
	if even, wide := drawnFar(0), drawnFar(1); even < 150 || even > 250 || wide < 230 {
		t.Errorf("a model spread should favour another family: %d of 400 evenly, %d widened", even, wide)
	}
	weight := func(spread int, name string) float64 {
		for _, x := range ComparisonAxes(Base{Model: "a", Params: map[string]any{}}, []string{"a"}, map[string][]string{"a": {"ink"}}, nil,
			Learnt{Spread: map[string]int{"lora": spread}}, dreamtest.Seeded()) {
			if x.Name == name {
				return x.weight
			}
		}
		return 0
	}
	if weight(1, "lora") != 2*weight(0, "lora") || weight(1, "strength") != weight(0, "strength") {
		t.Errorf("a LoRA spread should double the LoRA axis and leave strength: %g %g", weight(1, "lora"), weight(1, "strength"))
	}
}
