package cloud

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestOnlyAgentsWorkIsLimited(t *testing.T) {
	for origin, want := range map[string]bool{"": false, store.OriginComposer: false, "compare": false, "chat": true, "mcp": true, "dream": true} {
		if got := limited(store.Job{Origin: origin}); got != want {
			t.Errorf("origin %q limited %v, want %v", origin, got, want)
		}
	}
}
