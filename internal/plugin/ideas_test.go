package plugin_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// A background menu whose embeddings wait out a busy fleet never reaches Radiance, and leaves the
// embedding model free for whoever asks next.
func TestAWaitForTheFleetLeavesForegroundEmbeddingsAlone(t *testing.T) {
	var embedded atomic.Int32
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/embeddings" {
			embedded.Add(1)
		}
		// A connection kept open would outlive the test's bubble.
		w.Header().Set("Connection", "close")
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	candidates := []string{"boats at the harbor", "a baker scores loaves", "a fox in the woods"}
	synctest.Test(t, func(t *testing.T) {
		const embedder = radiancefake.EmbedModel
		cold := radiance.Fleet{Models: []radiance.FleetModel{{ID: embedder, State: "stopped"}, {ID: "painter", State: "resident", InFlight: 1}}}
		s := plugin.Services{Radiance: radiance.New(upstream.URL, ""), Models: config.Models{Embedding: embedder}, Ideas: ideas.NewMemory(),
			Background: upkeep.New(func(context.Context) (radiance.Fleet, error) { return cold, nil }, upkeep.Window{}, 60)}
		if _, compared, lost := s.Compiler(nil, true).Select(t.Context(), ideas.Brief{}, candidates, 2); compared != "" || !strings.HasPrefix(lost, "The embedding model was busy with other work") {
			t.Errorf("the background menu compared by %q, lost %q", compared, lost)
		}
		if n := embedded.Load(); n != 0 {
			t.Errorf("Radiance was asked for embeddings %d times while its fleet was busy", n)
		}
		_, _, lost := s.Compiler(nil, false).Select(t.Context(), ideas.Brief{}, candidates, 2)
		if n := embedded.Load(); n != 1 || strings.Contains(lost, "busy") || strings.Contains(lost, "didn't answer") {
			t.Errorf("the foreground asked %d times, lost %q", n, lost)
		}
	})
}
