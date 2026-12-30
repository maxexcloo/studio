package provider

import (
	"math"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Radiance resizes to outscale times the source, so every target, odd sources included, has to
// come out at exactly its long side.
func TestUpscaleFactorsReachTheirTarget(t *testing.T) {
	t.Parallel()
	for _, source := range [][2]int{{833, 1251}, {1251, 833}, {1023, 1023}, {997, 1499}, {1, 1999}, {1217, 641}, {1024, 1536}} {
		item := items.Media{Width: source[0], Height: source[1]}
		for _, target := range []int{2048, 4096} {
			if long := math.Round(float64(max(item.Width, item.Height)) * upscaleFactor(item, jobrequest.Upscale{Target: target})); int(long) != target {
				t.Errorf("%v to %d makes %v", source, target, long)
			}
		}
	}
	// 833x1251 at 4K restores at 4x, so the limit applies to the 3332x5004 it restores to.
	if scale := upscaleScale(items.Media{Width: 833, Height: 1251}, 2727, 4096); scale != 4 {
		t.Fatalf("833x1251 to 4K restores at %dx", scale)
	}
}
