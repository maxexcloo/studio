package radiance

import (
	"context"
	"net"
	"syscall"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// A text model's outage leaves the vision model asked, and the other way round.
func TestCloudOutageRestsOnlyThatModel(t *testing.T) {
	a := &Assistant{Model: "cloud/text", Vision: "cloud/vision", CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) {
		if model == "cloud/text" {
			return "", &remote.Error{Status: 500}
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

// A gateway blip is asked again once and rests briefly; a provider's limit rests until its reset.
func TestCloudBlipsRestBrieflyAndLimitsUntilTheirReset(t *testing.T) {
	wait := blipWait
	blipWait = 0
	t.Cleanup(func() { blipWait = wait })
	var calls int
	failures := []error{&net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}}
	a := &Assistant{Model: "cloud/text", CloudChat: func(context.Context, string, []ChatMessage) (string, error) {
		calls++
		if len(failures) > 0 {
			err := failures[0]
			failures = failures[1:]
			return "", err
		}
		return "fine", nil
	}}
	if reply, ok, err := a.AskCloud(t.Context(), nil); !ok || err != nil || reply != "fine" || calls != 2 {
		t.Fatalf("a refused connection should be asked again: %q %v %v after %d calls", reply, ok, err, calls)
	}
	restFor := func(err error) time.Duration {
		t.Helper()
		failures = []error{err, err}
		if _, ok, _ := a.AskCloud(t.Context(), nil); ok {
			t.Fatal("the model should be out")
		}
		rest := time.Until(a.until["cloud/text"])
		delete(a.until, "cloud/text")
		return rest
	}
	if rest := restFor(&remote.Error{Status: 503}); rest > blipRest || rest < blipRest-time.Second {
		t.Fatalf("a restarting gateway rested %v", rest)
	}
	if rest := restFor(&remote.Error{Status: 429, RetryAfter: 2 * time.Hour}); rest < time.Hour {
		t.Fatalf("a limit should rest until its reset, rested %v", rest)
	}
	if rest := restFor(&remote.Error{Status: 429}); rest < cloudRest-time.Second {
		t.Fatalf("a limit without a reset should rest cloudRest, rested %v", rest)
	}
}
