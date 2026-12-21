package radiance

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/remote"
)

// A text model's outage leaves the vision model asked, and the other way round.
func TestCloudOutageRestsOnlyThatModel(t *testing.T) {
	a := &Assistant{Model: "cloud/text", Vision: "cloud/vision", CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) {
		if model == "cloud/text" {
			return "", &remote.Error{Status: 503}
		}
		return "seen", nil
	}}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err != nil || !a.CloudOut() {
		t.Fatalf("an out text model should rest: %v %v", ok, err)
	}
	if reply, ok, err := a.AskVision(t.Context(), nil); !ok || err != nil || reply != "seen" {
		t.Fatalf("the vision model should still answer: %q %v %v", reply, ok, err)
	}
}
