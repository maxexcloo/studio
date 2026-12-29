package queue

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A draft is about a megapixel in the shape asked for, within its model's own limits: never larger than
// its stock size, nor under the fewest pixels it draws well at.
func TestDraftSizeKeepsWithinTheCard(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		card  Capabilities
		ratio float64
		want  string
	}{
		{Capabilities{}, 0, "1024x1024"},
		{Capabilities{DefaultSize: "2048x2048"}, 0, "1024x1024"},
		{Capabilities{DefaultSize: "2048x2048"}, 16.0 / 9, "1360x768"},
		{Capabilities{DefaultSize: "1536x2304"}, 0, "832x1248"},
		// A stock size already about 1K is the draft, as is a smaller one.
		{Capabilities{DefaultSize: "1152x896"}, 0, "1152x896"},
		{Capabilities{DefaultSize: "768x768"}, 0, "768x768"},
		{Capabilities{DefaultSize: "768x768"}, 4, "1536x384"},
		{Capabilities{MaxPixels: 256 * 256, SizeMultiple: 16}, 0, "256x256"},
		{Capabilities{DefaultSize: "2048x2048", MinPixels: 2048 * 2048, MaxPixels: 2048 * 2048}, 0, "2048x2048"},
		{Capabilities{DefaultSize: "2048x2048", MinPixels: 1024 * 1536}, 2.0 / 3, "1024x1536"},
	} {
		if got := c.card.Draft(c.ratio); got != c.want {
			t.Errorf("%+v at %v drafts at %s, want %s", c.card, c.ratio, got, c.want)
		}
	}
	for _, ratio := range []float64{0, 1, 4.0 / 5, 16.0 / 9, 9.0 / 16, 3, 1.0 / 3} {
		card := Capabilities{DefaultSize: "2048x2048", SizeMultiple: 32, MinPixels: 1_500_000}
		if w, h := radiance.Size(card.Draft(ratio)); w*h < card.MinPixels || w*h > card.MinPixels*11/10 || w%32 != 0 || h%32 != 0 {
			t.Errorf("a floor of %d pixels at %v drafts at %dx%d", card.MinPixels, ratio, w, h)
		}
	}
}

// Work that moves to another model keeps its size unless that model can't draw it.
func TestResizeLiftsASizeUnderTheModelsFloor(t *testing.T) {
	t.Parallel()
	card := radiance.Model{Capabilities: radiance.Capabilities{Image: true}}
	for floor, want := range map[int]string{0: `"1024x1024"`, 1536 * 1536: `"1536x1536"`} {
		card.Metadata.MinPixels = floor
		params := map[string]json.RawMessage{"size": json.RawMessage(`"1024x1024"`)}
		if resize(card, params); string(params["size"]) != want {
			t.Errorf("a floor of %d made %s, want %s", floor, params["size"], want)
		}
	}
}

// Dream chooses its own sizes, however many images its card makes.
func TestDreamsRunsAreNotBulkDrafts(t *testing.T) {
	t.Parallel()
	job := store.Job{Kind: "image", Origin: "dream"}
	params := map[string]json.RawMessage{"size": json.RawMessage(`"2048x2048"`)}
	if err := (&Queue{}).applyDraftSize(t.Context(), store.Account{}, &job, params, 100); err != nil || job.Draft || string(params["size"]) != `"2048x2048"` {
		t.Errorf("Dream's run became %s, draft %v: %v", params["size"], job.Draft, err)
	}
}
