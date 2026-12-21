package radiance

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestStreamedRefusalsAreRetriedAsTheirStatusSays(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	images := func(prompt string) error {
		request := []byte(`{"model":"` + radiancefake.ImageModel + `","prompt":"` + prompt + `","stream":true}`)
		return client.Images(context.Background(), "generations", request, func(Image) error { return nil })
	}

	err := images("fixture:load-timeout")
	if _, again := Again(err); !again || err.Error() != "The model took too long to load" {
		t.Fatalf("a load timeout isn't sent again: %v", err)
	}
	err = images("fixture:weights-unavailable")
	if _, again := Again(err); again || Temporary(err) || err.Error() != "Model files missing" {
		t.Fatalf("missing weights are retried: %v", err)
	}
	err = images("fixture:refused-in-stream")
	if _, again := Again(err); again || Temporary(err) || err.Error() != "Radiance returned HTTP 400: fixture refused the steps" {
		t.Fatalf("a refused request is retried: %v", err)
	}

	var headroom errorBody
	headroom.Error.Type = "server_error"
	headroom.Error.Message = "loras: 5.81 GiB of memory is available, and this wants 1.11 GiB with 6.00 GiB to spare (--host-headroom-mib)"
	err = streamError(headroom)
	if _, again := Again(err); !again || err.Error() != "Not enough memory right now" {
		t.Fatalf("a streamed host-headroom refusal isn't retried as insufficient memory: %v", err)
	}
}

func TestOnlyRefusalsAndLostConnectionsAreTemporary(t *testing.T) {
	_, err := New("http://127.0.0.1:1", "").Video(context.Background(), "video")
	if !Temporary(err) {
		t.Errorf("a refused connection isn't temporary: %v", err)
	}
	for _, err := range []error{errors.New("Radiance video failed: out of frames"), context.Canceled, &HTTPError{Status: 501}} {
		if Temporary(err) {
			t.Errorf("%v is temporary", err)
		}
	}
	if !Temporary(&HTTPError{Status: 503}) {
		t.Error("a 503 isn't temporary")
	}
	if Temporary(&HTTPError{Status: 500, Code: "unsupported"}) {
		t.Error("a 500 is temporary")
	}
	if Temporary(&HTTPError{Status: 503, Code: "load_failed"}) {
		t.Error("a failed load is temporary")
	}
}

func TestRetryAfterIsHonouredUpToACap(t *testing.T) {
	if delay, again := Again(&HTTPError{Status: 503, Code: "insufficient_memory", RetryAfter: 7 * time.Second}); !again || delay != 7*time.Second {
		t.Errorf("Retry-After = %v, %v", delay, again)
	}
	if delay, _ := Again(&HTTPError{Status: 503, RetryAfter: time.Hour}); delay != maxRetryAfter {
		t.Errorf("a long Retry-After waits %v", delay)
	}
	if _, again := Again(&HTTPError{Status: 500, Code: "unsupported"}); again {
		t.Error("a 500 is sent again")
	}
}
