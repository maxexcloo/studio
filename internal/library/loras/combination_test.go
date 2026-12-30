package loras

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Radiance truncates a stack wider than the model's adapter slots, so a combination keeps only
// the LoRAs that fit beside those before them.
func TestCombinationKeepsWithinTheModelsAdapterSlots(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	client := radiance.New(upstream.URL, "")
	names := []string{radiancefake.Adapter}
	for i := range 4 {
		name := fmt.Sprintf("fixture-extra-%d", i)
		if _, err := client.SetAdapter(ctx, name, "/fixture/"+name+".safetensors", true); err != nil {
			t.Fatal(err)
		}
		names = append(names, name)
	}
	db := librarytest.Store(t)
	kept, err := Combination(ctx, db, client, names, "a gum tree", radiancefake.ImageModel)
	if err != nil || !slices.Equal(kept, names[:4]) {
		t.Fatalf("kept %v, %v; want the first four of %v", kept, err, names)
	}
}
