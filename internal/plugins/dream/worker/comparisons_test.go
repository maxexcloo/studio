package worker

import (
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A finished job leaves its model open, when Dream has Radiance judge the model's LoRAs; what it
// said is kept for the catalogue once the model closes.
func TestLoRAsAreJudgedWhileTheirModelIsOpen(t *testing.T) {
	t.Parallel()
	db, _ := dreamtest.DreamStore(t)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture")})
	s.Radiance.Fits = db.Models
	s.judgeLoRAs(t.Context(), radiancefake.ImageModel)
	if got := s.Radiance.KnownLoRAs(t.Context(), radiancefake.ImageModel); !slices.Equal(got, []string{radiancefake.Adapter}) {
		t.Fatalf("known LoRAs %v", got)
	}
}
