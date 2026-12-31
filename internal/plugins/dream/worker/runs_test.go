package worker

import (
	"math"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
)

func TestDreamRunsKindsAndModelsWhileHoldingDailyShares(t *testing.T) {
	t.Parallel()
	limit := map[string]int{"image": 96, "video": 12}
	used := map[string]int{}
	share := func(kind string) float64 { return float64(used[kind]) / float64(limit[kind]) }
	whole := map[string]int{"image": learn.RunLength("image", 0, 0), "video": learn.RunLength("video", 0, 0)}
	var r learn.Run
	switches := 0
	for range limit["image"] + limit["video"] {
		var open []string
		for _, kind := range []string{"image", "video"} {
			if used[kind] < limit[kind] {
				open = append(open, kind)
			}
		}
		kind := ordered(open, share, r, func(string) bool { return true })[0]
		if kind == r.Kind {
			r.Length++
		} else {
			switches += min(r.Length, 1)
			r = learn.Run{Kind: kind, Length: 1, Whole: whole[kind]}
		}
		used[kind]++
		// Neither kind gets further ahead of the other's share than one of its runs.
		if gap := math.Abs(share("image") - share("video")); gap > float64(whole["video"])/float64(limit["video"])+1e-9 {
			t.Fatalf("shares drifted %.2f apart at %v", gap, used)
		}
	}
	if used["image"] != limit["image"] || used["video"] != limit["video"] {
		t.Fatalf("the day should make each kind's limit: %v", used)
	}
	// One switch into and out of each clip's run, where alternating would switch around every clip.
	if most := 2 * limit["video"] / whole["video"]; switches > most {
		t.Fatalf("%d switches over %d cards, want at most %d", switches, limit["image"]+limit["video"], most)
	}

	if got := (learn.Mix{Keep: "b", Last: "b"}).Model([]string{"a", "b"}, nil, dreamtest.Seeded()); got != "b" {
		t.Fatalf("an unfinished run should keep its model: %s", got)
	}
}
