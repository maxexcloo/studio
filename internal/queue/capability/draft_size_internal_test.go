package capability

import (
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A draft is about a megapixel in the shape asked for, within its model's own limits: never larger than
// its stock size, nor under the fewest pixels it draws well at.
func TestDraftSizeKeepsWithinTheCard(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		card  Set
		ratio float64
		want  string
	}{
		{Set{}, 0, "1024x1024"},
		{Set{DefaultSize: "2048x2048"}, 0, "1024x1024"},
		{Set{DefaultSize: "2048x2048"}, 16.0 / 9, "1360x768"},
		{Set{DefaultSize: "1536x2304"}, 0, "832x1248"},
		// A stock size already about 1K is the draft, as is a smaller one.
		{Set{DefaultSize: "1152x896"}, 0, "1152x896"},
		{Set{DefaultSize: "768x768"}, 0, "768x768"},
		{Set{DefaultSize: "768x768"}, 4, "1536x384"},
		{Set{MaxPixels: 256 * 256, SizeMultiple: 16}, 0, "256x256"},
		{Set{DefaultSize: "2048x2048", MinPixels: 2048 * 2048, MaxPixels: 2048 * 2048}, 0, "2048x2048"},
		{Set{DefaultSize: "2048x2048", MinPixels: 1024 * 1536}, 2.0 / 3, "1024x1536"},
	} {
		if got := c.card.Draft(c.ratio); got != c.want {
			t.Errorf("%+v at %v drafts at %s, want %s", c.card, c.ratio, got, c.want)
		}
	}
	for _, ratio := range []float64{0, 1, 4.0 / 5, 16.0 / 9, 9.0 / 16, 3, 1.0 / 3} {
		card := Set{DefaultSize: "2048x2048", SizeMultiple: 32, MinPixels: 1_500_000}
		if w, h := radiance.Size(card.Draft(ratio)); w*h < card.MinPixels || w*h > card.MinPixels*11/10 || w%32 != 0 || h%32 != 0 {
			t.Errorf("a floor of %d pixels at %v drafts at %dx%d", card.MinPixels, ratio, w, h)
		}
	}
}
