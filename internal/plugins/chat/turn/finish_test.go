package turn

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strings"
	"syscall"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A reply a model's server turns down says so plainly, with the server's reason on the next line.
func TestFailedReplyShowsTheReason(t *testing.T) {
	t.Parallel()
	refusal := &radiance.HTTPError{Status: 400, Message: "Unsupported parameter: 'reasoning_effort' is not supported with this model."}
	if got := failed(refusal); got != "The model could not reply\n"+refusal.Message {
		t.Fatalf("a refusal showed as %q", got)
	}
	if got := failed(choosing.ErrModel); got != choosing.ErrModel.Error() {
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

// Each common failure says what went wrong and what to do, without the server's internals.
func TestFailedReplyIsActionable(t *testing.T) {
	t.Parallel()
	const (
		slow        = "The model took too long to reply"
		unreachable = "Could not reach the model — try again in a moment"
		temporary   = "The model server returned a temporary error — try again"
	)
	post := func(err error) error { return &url.Error{Op: "Post", URL: "http://10.0.0.5:8080/v1", Err: err} }
	for _, c := range []struct {
		err  error
		want string
	}{
		{context.DeadlineExceeded, slow},
		{post(context.DeadlineExceeded), slow},
		{post(context.Canceled), "Studio stopped during this reply"},
		{errToolRounds, "Reached the tool-round limit — send a follow-up to continue"},
		{fmt.Errorf("reply: %w", asking.ErrUnusable), "The model returned an unreadable reply — try again or switch models"},
		{post(errors.New("no such host")), unreachable},
		{&net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}, unreachable},
		{syscall.ECONNRESET, unreachable},
		{io.ErrUnexpectedEOF, unreachable},
		{&radiance.HTTPError{Status: 502}, temporary},
		{&radiance.HTTPError{Status: 503}, temporary},
		{&radiance.HTTPError{Status: 504}, temporary},
		{&radiance.HTTPError{Status: 503, Message: "queue full"}, "The model is busy"},
		{&radiance.HTTPError{Status: 500}, "The model server returned an error"},
		{&radiance.HTTPError{Status: 500, Message: "the sampler failed"}, "The model could not reply\nthe sampler failed"},
		{&radiance.HTTPError{Status: 500, Message: "open /srv/models/a.bin: no such file"}, "The model server returned an error"},
		{&radiance.HTTPError{Status: 400, Message: "see https://example.test/help"}, "The model refused this message — edit it or switch models"},
		{&radiance.StreamError{Message: "dial 10.0.0.5:8080 failed"}, "Radiance stopped this reply"},
	} {
		if got := failed(c.err); got != c.want {
			t.Errorf("%v showed as %q, want %q", c.err, got, c.want)
		}
	}
}
