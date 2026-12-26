package radiance

import (
	"context"
	"fmt"
	"io"
	"net"
	"syscall"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// A text model's outage leaves the cloud model that reads images asked, which reads them in its
// place while a person is here.
func TestCloudOutageRestsOnlyThatModel(t *testing.T) {
	wait := blipWait
	blipWait = 0
	t.Cleanup(func() { blipWait = wait })
	text, vision := Model{ID: "cloud/text"}, Model{ID: "cloud/vision"}
	vision.Capabilities.ImageInput = true
	a := &Assistant{Model: "cloud/text", CloudModels: func(context.Context) ([]Model, error) { return []Model{text, vision}, nil },
		CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) {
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
		failures = []error{err, err, err}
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

// 500, wrapped EOF/ErrUnexpectedEOF and short 429s retry up to twice before falling back; 401/400
// and long 429s do not retry.
func TestCloudRetries500EOFAndShort429(t *testing.T) {
	wait := blipWait
	blipWait = 0
	t.Cleanup(func() { blipWait = wait })
	for name, errs := range map[string][]error{
		"http500":        {&remote.Error{Status: 500}, &remote.Error{Status: 500}},
		"wrapped_eof":    {fmt.Errorf("read: %w", io.EOF)},
		"unexpected_eof": {fmt.Errorf("stream: %w", io.ErrUnexpectedEOF), io.ErrUnexpectedEOF},
		"short_429":      {&remote.Error{Status: 429, RetryAfter: time.Millisecond}},
	} {
		t.Run(name, func(t *testing.T) {
			remaining := append([]error(nil), errs...)
			calls := 0
			a := &Assistant{Model: "cloud/text", CloudChat: func(context.Context, string, []ChatMessage) (string, error) {
				calls++
				if len(remaining) > 0 {
					err := remaining[0]
					remaining = remaining[1:]
					return "", err
				}
				return "ok", nil
			}}
			if reply, ok, err := a.AskCloud(t.Context(), nil); !ok || err != nil || reply != "ok" || calls != len(errs)+1 {
				t.Fatalf("got reply=%q ok=%v err=%v calls=%d, want %d", reply, ok, err, calls, len(errs)+1)
			}
		})
	}
	// Wrapped EOF exhausting retries rests briefly and falls back.
	calls := 0
	a := &Assistant{Model: "cloud/text", CloudChat: func(context.Context, string, []ChatMessage) (string, error) {
		calls++
		return "", fmt.Errorf("read: %w", io.EOF)
	}}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err != nil || calls != maxBlipRetries+1 || !a.CloudOut() {
		t.Fatalf("exhausted EOF: ok=%v err=%v calls=%d out=%v", ok, err, calls, a.CloudOut())
	}
	// Long 429 does not retry and rests for RetryAfter.
	calls = 0
	a = &Assistant{Model: "cloud/text", CloudChat: func(context.Context, string, []ChatMessage) (string, error) {
		calls++
		return "", &remote.Error{Status: 429, RetryAfter: time.Minute}
	}}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err != nil || calls != 1 {
		t.Fatalf("long 429 should not retry: ok=%v err=%v calls=%d", ok, err, calls)
	}
	// 401 returns immediately without retrying.
	calls = 0
	a = &Assistant{Model: "cloud/text", CloudChat: func(context.Context, string, []ChatMessage) (string, error) {
		calls++
		return "", &remote.Error{Status: 401}
	}}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err == nil || calls != 1 {
		t.Fatalf("401 should fail immediately: ok=%v err=%v calls=%d", ok, err, calls)
	}
}

// Background work goes to the away model only while nobody is here, and back to the attended
// model the moment someone queues work; what a person asks for always uses the attended model.
func TestBackgroundWorkSwitchesToTheAwayModelWhileNobodyIsHere(t *testing.T) {
	away := true
	var asked []string
	a := &Assistant{Model: "cloud/text", Away: "local-chat", Unattended: func(context.Context) bool { return away },
		CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) {
			asked = append(asked, model)
			return "ok", nil
		}}
	cold := Model{ID: "local-chat", State: "cold"}
	cold.Capabilities.Chat = true
	background := WithBackground(t.Context())
	if _, ok, _ := a.AskCloud(background, nil); ok || len(asked) != 0 {
		t.Fatalf("background work while away should skip the cloud model, asked %v", asked)
	}
	if model, ok := a.Local(background, []Model{cold}, "", false); !ok || model != "local-chat" {
		t.Fatalf("background work while away should load the away model, got %q", model)
	}
	if status := a.Status(t.Context()); !status.Away || status.Model != "local-chat" || status.Done != 1 {
		t.Fatalf("status while away: %+v", status)
	}
	if _, ok, _ := a.AskCloud(t.Context(), nil); !ok || len(asked) != 1 {
		t.Fatal("what a person asks for should use the attended model while away")
	}
	away = false
	if _, ok, _ := a.AskCloud(background, nil); !ok || len(asked) != 2 {
		t.Fatal("background work should go back to the attended model once someone is here")
	}
	if model, ok := a.Local(background, []Model{cold}, "", false); ok {
		t.Fatalf("background work shouldn't load the away model while someone is here, got %q", model)
	}
	// Nor does it use a model Radiance already holds, which is the person's while they are here.
	warm := Model{ID: "local-vision", State: "resident"}
	warm.Capabilities.Chat, warm.Capabilities.ImageInput = true, true
	if model, ok := a.Local(background, []Model{warm}, "", false); ok {
		t.Fatalf("background work shouldn't use a resident model while someone is here, got %q", model)
	}
	if model, ok := a.LocalVision(background, []Model{warm}, false); ok {
		t.Fatalf("background work shouldn't read images on a resident model while someone is here, got %q", model)
	}
	if model, ok := a.Local(t.Context(), []Model{warm}, "", false); !ok || model != "local-vision" {
		t.Fatalf("what a person asks for should use the resident model, got %q", model)
	}
	if status := a.Status(t.Context()); status.Away || status.Model != "cloud/text" {
		t.Fatalf("status while here: %+v", status)
	}
}

// A cloud gateway outage while listing models lets AskVision fall back rather than fail.
func TestAskVisionFallsBackOnGatewayOutage(t *testing.T) {
	a := &Assistant{
		Model:       "cloud/text",
		CloudModels: func(context.Context) ([]Model, error) { return nil, &remote.Error{Status: 503} },
	}
	if _, ok, err := a.AskVision(t.Context(), nil); ok || err != nil {
		t.Fatalf("a gateway outage should fall back: %v %v", ok, err)
	}
	a.CloudModels = func(context.Context) ([]Model, error) { return nil, &remote.Error{Status: 401} }
	if _, ok, err := a.AskVision(t.Context(), nil); ok || err == nil {
		t.Fatalf("a rejected key should return its error: %v %v", ok, err)
	}
}

// A caller whose own time is already spent rests nothing: only CloudWait running out is an outage.
func TestCloudAskOutOfItsCallersTimeRestsNothing(t *testing.T) {
	a := &Assistant{Model: "cloud/text", CloudChat: func(ctx context.Context, _ string, _ []ChatMessage) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	}}
	ctx, cancel := context.WithTimeout(t.Context(), time.Millisecond)
	defer cancel()
	if _, ok, err := a.AskCloud(ctx, nil); ok || err == nil || a.CloudOut() {
		t.Fatalf("a caller out of time should rest nothing: %v %v out=%v", ok, err, a.CloudOut())
	}
}

// A cloud model configured without a chat gateway falls back cleanly instead of panicking.
func TestCloudModelWithoutGatewayFallsBack(t *testing.T) {
	a := &Assistant{Model: "cloud/text"}
	if !a.CloudOut() {
		t.Fatal("CloudOut should be true without CloudChat")
	}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err != nil {
		t.Fatalf("AskCloud without CloudChat: ok=%v err=%v", ok, err)
	}
	if a.ReadsImages(t.Context(), nil) {
		t.Fatal("ReadsImages should be false without CloudChat")
	}
}
