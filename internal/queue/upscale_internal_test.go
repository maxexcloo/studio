package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

// Radiance refuses a still's size unless 2|W·h − H·w| ≤ w + h (restorations.cpp), so every size
// Studio asks for, odd sources included, has to pass that rule and reach its target.
func TestUpscaleSizesKeepRadiancesAspectRule(t *testing.T) {
	for _, source := range [][2]int{{833, 1251}, {1251, 833}, {1023, 1023}, {997, 1499}, {1, 1999}, {1217, 641}, {1024, 1536}} {
		w, h := source[0], source[1]
		for _, target := range []int{0, 2048, 4096} {
			width, height := upscaleSize(store.Media{Width: w, Height: h}, target)
			if d := width*h - height*w; 2*max(d, -d) > w+h {
				t.Errorf("%dx%d to %d asks %dx%d, which Radiance refuses", w, h, target, width, height)
			}
			if target != 0 && max(width, height) != target {
				t.Errorf("%dx%d to %d asks %dx%d", w, h, target, width, height)
			}
		}
	}
	// 833x1251 at 4K restores at 4x, so the limit applies to the 3332x5004 it restores to.
	if scale := upscaleScale(store.Media{Width: 833, Height: 1251}, 2727, 4096); scale != 4 {
		t.Fatalf("833x1251 to 4K restores at %dx", scale)
	}
}
