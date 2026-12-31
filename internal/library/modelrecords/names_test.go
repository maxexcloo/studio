package modelrecords

import (
	"testing"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A model reads the same in pickers, the gallery and the queue: its record's name over its card's.
func TestModelNameIsTheRecordsThenTheCards(t *testing.T) {
	t.Parallel()
	card := radiance.Model{ID: "harbour-i8"}
	card.Metadata.Name = "Harbour Card"
	for saved, want := range map[string]string{"Harbour": "Harbour", "": "Harbour Card"} {
		if got := Name(card, saved); got != want {
			t.Errorf("saved %q: %q, want %q", saved, got, want)
		}
	}
	if got := Name(radiance.Model{ID: "harbour-i8"}, ""); got != modelnames.FromID("harbour-i8") {
		t.Errorf("unnamed model: %q", got)
	}
}
