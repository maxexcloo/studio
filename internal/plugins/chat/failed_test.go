package chat

import (
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A reply a model's server refuses shows the server's reason, as the composer shows a cloud failure.
func TestFailedReplyShowsTheRefusal(t *testing.T) {
	refusal := &radiance.HTTPError{Status: 400, Message: "Unsupported parameter: 'reasoning_effort' is not supported with this model."}
	if got := failed(refusal); got != "The model refused this reply: "+refusal.Message {
		t.Fatalf("a refusal showed as %q", got)
	}
	if got := failed(&radiance.HTTPError{Status: 502}); got != "Studio could not finish this reply" {
		t.Fatalf("a refusal without a reason showed as %q", got)
	}
}
