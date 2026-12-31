package cloud

import (
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/modelnames"
)

// Grok's media downloads without naming its hosts in Media Hosts; another provider's still needs them.
func TestGrokMediaHostsAreAllowedAutomatically(t *testing.T) {
	c := &cloud{hosts: []string{"media.example.org"}}
	if got := c.mediaHosts(modelnames.CloudCardOf("video", "grok-imagine-video-1.5")); !slices.Equal(got, []string{"media.example.org", "imagine-public.x.ai", "vidgen.x.ai"}) {
		t.Fatalf("Grok's hosts = %v", got)
	}
	if got := c.mediaHosts(modelnames.CloudCardOf("image", "gpt-image-2")); !slices.Equal(got, c.hosts) {
		t.Fatalf("another model's hosts = %v", got)
	}
}
