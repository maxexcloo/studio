package chat

import (
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A reply a model's server turns down says so plainly, with the server's reason on the next line.
func TestFailedReplyShowsTheReason(t *testing.T) {
	refusal := &radiance.HTTPError{Status: 400, Message: "Unsupported parameter: 'reasoning_effort' is not supported with this model."}
	if got := failed(refusal); got != "The model could not reply\n"+refusal.Message {
		t.Fatalf("a refusal showed as %q", got)
	}
	if got := failed(&radiance.HTTPError{Status: 502}); got != "Studio could not finish this reply" {
		t.Fatalf("a refusal without a reason showed as %q", got)
	}
}
