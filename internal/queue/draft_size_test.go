package queue

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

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
