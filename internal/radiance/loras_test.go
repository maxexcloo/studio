package radiance

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// Radiance says which adapters apply only on an open model; a cold one leaves it unknown, unless
// their ranks already sum past its card's max_lora_rank.
func TestLoRAFitsAsRadianceValidates(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	for _, c := range []struct {
		model       string
		names       []string
		fits, known bool
	}{
		{radiancefake.ImageModel, []string{radiancefake.Adapter}, true, true},
		{radiancefake.ImageModel, []string{"another-base"}, false, true},
		{radiancefake.ColdModel, []string{radiancefake.OtherAdapter}, false, false},
		{radiancefake.ColdModel, []string{radiancefake.OtherAdapter, radiancefake.Adapter}, false, true},
	} {
		if fits, known := client.LoRAFits(t.Context(), c.model, c.names...); fits != c.fits || known != c.known {
			t.Errorf("%v on %s: fits %v, known %v", c.names, c.model, fits, known)
		}
	}
}

// What Radiance said of adapters outlasts the client, so a restarted Studio asks nothing it already
// knows, and a model that isn't open is never asked.
func TestLoRAFitsAreKept(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	fake := radiancefake.New()
	var asked atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/loras/validate" {
			asked.Add(1)
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	for range 2 {
		client := New(upstream.URL, "fixture-key")
		client.Fits = db
		if fits, known := client.LoRAFits(t.Context(), radiancefake.ImageModel, radiancefake.Adapter); !fits || !known {
			t.Fatalf("fits %v, known %v", fits, known)
		}
		if _, known := client.LoRAFits(t.Context(), radiancefake.ColdModel, radiancefake.OtherAdapter); known {
			t.Fatal("a cold model's adapters became known")
		}
		if got := client.KnownLoRAs(t.Context(), radiancefake.ImageModel); !slices.Equal(got, []string{radiancefake.Adapter}) {
			t.Fatalf("known LoRAs %v", got)
		}
	}
	if n := asked.Load(); n != 1 {
		t.Fatalf("Radiance was asked %d times", n)
	}
}
