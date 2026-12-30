package failures

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestALoadThatFoundNoMemoryCountsAgainstItsModel(t *testing.T) {
	t.Parallel()
	for err, want := range map[error]bool{
		&radiance.HTTPError{Status: 503, Code: "insufficient_memory"}: true,
		fleet.HeldError{Why: fleet.WaitingForMemory}:                  true,
		context.Canceled: false,
		&radiance.HTTPError{Status: 400, Message: "bad size"}: false,
	} {
		if got := Breaks(err); got != want {
			t.Errorf("%v counts against its model: %v, want %v", err, got, want)
		}
	}
}
