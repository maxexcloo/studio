package radiance

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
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
