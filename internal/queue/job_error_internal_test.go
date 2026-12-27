package queue

import (
	"context"
	"net/url"
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A failed run says what went wrong and what to do, without the server's internals.
func TestAFailedRunIsActionable(t *testing.T) {
	t.Parallel()
	const (
		memory      = "Out of memory — other models may hold it; try again shortly"
		restart     = "The model is restarting — try again"
		unavailable = "The generator is temporarily unavailable — try again"
		unexplained = "The generator returned an error — try again or switch models"
		refused     = "The generator refused this run — check its settings"
	)
	post := func(err error) error { return &url.Error{Op: "Post", URL: "http://10.0.0.5:8080/v1", Err: err} }
	for _, c := range []struct {
		err  error
		want string
	}{
		{&radiance.HTTPError{Status: 503, Code: "insufficient_memory", Message: "out of memory"}, "Not enough memory right now"},
		{&radiance.HTTPError{Status: 429}, "The generator is busy right now"},
		{&radiance.HTTPError{Status: 400, Message: "size: must be one of 1024x1024"}, "size: must be one of 1024x1024"},
		{&radiance.HTTPError{Status: 400, Message: "cannot read /srv/media/a.png"}, refused},
		{&radiance.HTTPError{Status: 404}, refused},
		{&radiance.HTTPError{Status: 500, Message: "this model is stopping"}, restart},
		{&radiance.HTTPError{Status: 503, Message: "this model is stopping"}, restart},
		{&radiance.HTTPError{Status: 500, Message: "CUDA out of memory at /srv/engine.py"}, memory},
		{&radiance.HTTPError{Status: 502}, unavailable},
		{&radiance.HTTPError{Status: 503, Message: "upstream 10.0.0.5:8080 refused"}, unavailable},
		{&radiance.HTTPError{Status: 504}, unavailable},
		{&radiance.HTTPError{Status: 500, Message: "the decoder failed"}, "The generator could not complete this run: the decoder failed"},
		{&radiance.HTTPError{Status: 500, Message: "open /srv/models/a.bin: no such file"}, unexplained},
		{&radiance.HTTPError{Status: 500, Message: "bad key sk-secret"}, unexplained},
		{&radiance.HTTPError{Status: 500, Message: strings.Repeat("trace ", 40)}, unexplained},
		{&radiance.HTTPError{Status: 500}, unexplained},
		{post(syscall.ECONNREFUSED), "Studio could not reach the generator — try again in a moment"},
		{&os.PathError{Op: "write", Path: "/srv/media/0", Err: syscall.ENOSPC}, "Studio could not access the media file"},
		{post(context.DeadlineExceeded), "The run timed out"},
		{post(context.Canceled), "The run was stopped"},
	} {
		if got := userJobError(c.err); got != c.want {
			t.Errorf("%v showed as %q, want %q", c.err, got, c.want)
		}
	}
}
