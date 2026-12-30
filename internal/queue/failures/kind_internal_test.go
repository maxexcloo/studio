package failures

import (
	"context"
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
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

// An invalid request never runs again, whether Radiance or the cloud refused it.
func TestAnInvalidCloudRequestNeverRetries(t *testing.T) {
	t.Parallel()
	if !Recurs(fmt.Errorf("cloud: %w", &remote.Error{Status: 422})) || Recurs(&remote.Error{Status: 503}) {
		t.Fatal("a cloud 422 should be permanent and a 503 temporary")
	}
}
