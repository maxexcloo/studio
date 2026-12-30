package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestAModelTheGatewayListsRunsInTheCloud(t *testing.T) {
	t.Parallel()
	q := &Queue{}
	q.SetCloud(func(id string) string { return map[string]string{"gpt-image-1": "image"}[id] }, nil)
	for _, test := range []struct {
		kind, model string
		want        provenance.Provider
	}{
		{"image", "gpt-image-1", provenance.ProviderCloud},
		{"video", "gpt-image-1", provenance.ProviderRadiance},
		{"image", "qwen-image-2.1", provenance.ProviderRadiance},
		{"image", "grok-imagine-image-2.0", provenance.ProviderCloud},
	} {
		if got := q.ProviderOf(test.kind, test.model); got != test.want {
			t.Errorf("%s makes a %s on %s, want %s", test.model, test.kind, got, test.want)
		}
	}
}
