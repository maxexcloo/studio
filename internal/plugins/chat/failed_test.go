package chat

import (
	"strings"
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
	if got := failed(errModel); got != errModel.Error() {
		t.Fatalf("a model no longer offered showed as %q", got)
	}
	billing := &radiance.HTTPError{Status: 402, Upstream: "Cloud gateway", Message: "Insufficient credits at https://billing.example.test"}
	if got := failed(billing); got != radiance.BillingErrorMessage || strings.Contains(got, "billing.example.test") {
		t.Fatalf("billing error leaked or misformatted: %q", got)
	}
	gw502 := &radiance.HTTPError{Status: 502, Upstream: "Cloud gateway", Message: "bad gateway"}
	if got := failed(gw502); got != radiance.GatewayErrorMessage {
		t.Fatalf("cloud 502 showed as %q", got)
	}
}
