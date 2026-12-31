package ideas

import (
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
)

// A writer that leans on one scene names mostly it, then a few others. What the pipeline keeps must
// stay as varied as these bounds, which its first ideas alone don't meet.
func TestWhatIsKeptIsVaried(t *testing.T) {
	t.Parallel()
	named := []string{
		"a woman in a red coat waits under a neon sign in the rain",
		"a woman in a red coat waits beside a neon window in the rain",
		"a woman in a red coat waits by a neon doorway in the rain",
		"a woman in a red coat runs past a neon sign in the rain",
		"beekeepers lift a frame of honeycomb in a clover field",
		"a woman in a red coat smokes under a neon sign in the rain",
		"two brothers repaint a fishing trawler at low tide",
		"a woman in a red coat turns beneath a neon arcade in the rain",
		"a cellist rehearses alone in an empty swimming pool",
		"a woman in a red coat stands near a neon taxi in the rain",
		"a glassblower swings molten glass over a stone floor",
		"a woman in a red coat laughs under a neon awning in the rain",
	}
	b := Brief{Recent: []string{"a woman in a red coat under a neon sign, rain on the street"}}
	w := &writer{list: func(int) string { return ideastest.Ideas(named...) }}
	compiler := Compiler{Ask: w.ask}
	plan, err := compiler.Choose(t.Context(), b, 4)
	if err != nil {
		t.Fatal(err)
	}
	varied := func(d Diversity) bool {
		return d.Alike < 0.1 && d.Openings == 0 && len(d.Motifs) == 0 && d.Kept == 1
	}
	if d := compiler.Measure(t.Context(), b, plan.Ideas); !varied(d) {
		t.Errorf("kept %q: %+v", plan.Ideas, d)
	}
	first := compiler.Measure(t.Context(), b, named[:4])
	if varied(first) || first.Alike < 0.5 || first.Openings != 0.75 || !slices.Contains(first.Motifs, "neon") {
		t.Errorf("the measure misses a writer settled on one scene: %+v", first)
	}
	if copied := compiler.Measure(t.Context(), Brief{}, []string{"a red fox", "a red fox"}); copied.Kept != 0.5 {
		t.Errorf("a copy counts as kept: %+v", copied)
	}
}
