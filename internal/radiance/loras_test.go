package radiance

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Radiance says which adapters apply only on an open model; a cold one leaves it unknown.
func TestLoRAFitsAsRadianceValidates(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	for _, c := range []struct {
		model, name string
		fits, known bool
	}{
		{radiancefake.ImageModel, radiancefake.Adapter, true, true},
		{radiancefake.ImageModel, "another-base", false, true},
		{radiancefake.ColdModel, radiancefake.Adapter, false, false},
	} {
		if fits, known := client.LoRAFits(t.Context(), c.model, c.name); fits != c.fits || known != c.known {
			t.Errorf("%s on %s: fits %v, known %v", c.name, c.model, fits, known)
		}
	}
}
