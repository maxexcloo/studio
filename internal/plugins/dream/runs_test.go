package dream

import (
	"math"
	"testing"
)

func TestDreamRunsKindsAndModelsWhileHoldingDailyShares(t *testing.T) {
	t.Parallel()
	limit := map[string]int{"image": 96, "video": 12}
	used := map[string]int{}
	share := func(kind string) float64 { return float64(used[kind]) / float64(limit[kind]) }
	var r run
	switches := 0
	for range limit["image"] + limit["video"] {
		var open []string
		for _, kind := range []string{"image", "video"} {
			if used[kind] < limit[kind] {
				open = append(open, kind)
			}
		}
		kind := ordered(open, share, r, func(string) bool { return true })[0]
		if kind == r.kind {
			r.length++
		} else {
			switches += min(r.length, 1)
			r = run{kind: kind, length: 1}
		}
		used[kind]++
		// Neither kind gets further ahead of the other's share than one of its runs.
		if gap := math.Abs(share("image") - share("video")); gap > float64(videoRun)/float64(limit["video"])+1e-9 {
			t.Fatalf("shares drifted %.2f apart at %v", gap, used)
		}
	}
	if used["image"] != limit["image"] || used["video"] != limit["video"] {
		t.Fatalf("the day should make each kind's limit: %v", used)
	}
	// One switch into and out of each two-clip run, where alternating would switch around every clip.
	if most := 2 * limit["video"] / videoRun; switches > most {
		t.Fatalf("%d switches over %d cards, want at most %d", switches, limit["image"]+limit["video"], most)
	}

	if got := (mix{keep: "b", last: "b"}).model([]string{"a", "b"}, nil, seeded()); got != "b" {
		t.Fatalf("an unfinished run should keep its model: %s", got)
	}
}
