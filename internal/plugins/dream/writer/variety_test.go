package writer

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// Dream compares ideas by meaning with an embedding model that is closed too, loading it where a card has room for it.
func TestIdeasLoadTheEmbeddingModelWhereThereIsRoom(t *testing.T) {
	t.Parallel()
	fleet := &radiancefake.Fleet{}
	fleet.Room("parked", 3<<30, false)
	upstream := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(upstream.Close)
	client := radiance.New(upstream.URL, "")
	s := New(&core.Service{Services: plugin.Services{Radiance: client, Models: config.Models{Embedding: radiancefake.EmbedModel}, Ideas: ideas.NewMemory(),
		Background: upkeep.New(client.FleetLoad, upkeep.Window{}, 6000)}})
	plan := s.compiler(accounts.Account{}, nil).Keep(t.Context(), ideas.Brief{}, ideas.Candidates{Plan: ideas.Plan{Given: 3}, Ideas: []string{"boats at the harbor", "a baker scores loaves", "a fox in the woods"}, Wanted: 2})
	if got := plan.Detail(); !strings.Contains(got, ideas.ByMeaning) || strings.Contains(got, "by words") {
		t.Errorf("history says %q", got)
	}
}

// History says one way ideas were compared, though a finished prompt may be checked for copies the other.
func TestHistorySaysOneWayIdeasWereCompared(t *testing.T) {
	t.Parallel()
	const lost = "The embedding model was busy with other work, so ideas were compared by words"
	for detail, want := range map[string]string{
		"": lost,
		"Kept 1 of 3 ideas, compared by words · " + lost: "Kept 1 of 3 ideas, compared by words · " + lost,
		"Kept 1 of 3 ideas, compared by meaning with E":  "Kept 1 of 3 ideas, compared by meaning with E",
	} {
		if got := noting(detail, lost); got != want {
			t.Errorf("%q becomes %q, want %q", detail, got, want)
		}
	}
}
