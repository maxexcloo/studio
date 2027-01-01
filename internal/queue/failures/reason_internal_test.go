package failures

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// A failed run says what went wrong and what to do, without the server's internals.
func TestAFailedRunIsActionable(t *testing.T) {
	t.Parallel()
	const (
		memory      = "Out of memory — other models may hold it; try again shortly"
		restart     = "The model is restarting — try again"
		unavailable = "The generator is temporarily unavailable — try again"
		unexplained = "The generator returned an error — try again or switch models"
		refused     = refusedRun
	)
	post := func(err error) error { return &url.Error{Op: "Post", URL: "http://10.0.0.5:8080/v1", Err: err} }
	for _, c := range []struct {
		err  error
		want string
	}{
		{&radiance.HTTPError{Status: 503, Code: "insufficient_memory", Message: "out of memory"}, "Not enough memory right now"},
		{&radiance.HTTPError{Status: 429}, "The generator is busy right now"},
		{&radiance.HTTPError{Status: 400, Message: "size: must be one of 1024x1024"}, "This model doesn't make that size — try another size"},
		{&radiance.HTTPError{Status: 400, Message: "loras: no local adapter named 'ink-wash'"}, "A LoRA in this request isn't installed"},
		{&radiance.HTTPError{Status: 400, Message: "loras: none of the adapters' modules is a module of this model"}, "A LoRA in this request is made for another model"},
		{&radiance.HTTPError{Status: 400, Message: "references[0].audio: the references hold more than 10 seconds together; this model takes no more"}, "The voice clips are too long for this model — use 10 seconds or less in all"},
		{&radiance.HTTPError{Status: 400, Message: "references[1].audio: the references hold more than 12.5 seconds together; this model takes no more"}, "The voice clips are too long for this model — use 12.5 seconds or less in all"},
		{&radiance.HTTPError{Status: 400, Message: "references[0].audio: the references are longer than this model takes"}, "The voice clips are too long for this model — use shorter ones"},
		{&radiance.HTTPError{Status: 400, Message: "num_inference_steps: must be at most 8"}, "This model doesn't take that step count"},
		{&radiance.HTTPError{Status: 400, Message: "tiling: unknown field"}, refused},
		{&radiance.HTTPError{Status: 404, Message: "no model 'fixture-model' is served here"}, noModel},
		{&radiance.HTTPError{Status: 500, Code: "weights_unavailable", Message: "no such file"}, "Model files missing"},
		{FieldError{"model", fmt.Errorf("%w: fixture-model", ErrUnknownModel)}, noModel},
		{Permanent{Reason{"The upscale's source is no longer in the gallery", sql.ErrNoRows}}, "The upscale's source is no longer in the gallery"},
		{errors.Join(Reason{Text: "The cloud provider refused Studio's credentials"}, errors.New("no other model can take this job")), "The cloud provider refused Studio's credentials"},
		{fmt.Errorf("%w: the provider's own words", ErrContent), "The provider refused this for its content"},
		{errors.New("engine: unexpected state 7"), "Studio could not finish this run — try again or switch models"},
		{&radiance.HTTPError{Status: 400, Message: "cannot read /srv/media/a.png"}, refused},
		{&radiance.HTTPError{Status: 404}, refused},
		{&radiance.HTTPError{Status: 500, Message: "this model is stopping"}, restart},
		{&radiance.HTTPError{Status: 503, Message: "this model is stopping"}, restart},
		{&radiance.HTTPError{Status: 500, Message: "CUDA out of memory at /srv/engine.py"}, memory},
		{&radiance.HTTPError{Status: 502}, unavailable},
		{&radiance.HTTPError{Status: 503, Message: "upstream 10.0.0.5:8080 refused"}, unavailable},
		{&radiance.HTTPError{Status: 504}, unavailable},
		{&radiance.HTTPError{Status: 500, Message: "the decoder failed"}, unexplained},
		{&radiance.HTTPError{Status: 500, Message: "open /srv/models/a.bin: no such file"}, unexplained},
		{&radiance.HTTPError{Status: 500, Message: "bad key sk-secret"}, unexplained},
		{&radiance.HTTPError{Status: 500, Message: strings.Repeat("trace ", 40)}, unexplained},
		{&radiance.HTTPError{Status: 500}, unexplained},
		{post(syscall.ECONNREFUSED), "Studio could not reach the generator — try again in a moment"},
		{&os.PathError{Op: "write", Path: "/srv/media/0", Err: syscall.ENOSPC}, "Studio could not access the media file"},
		{post(context.DeadlineExceeded), "The run timed out"},
		{post(context.Canceled), "The run was stopped"},
	} {
		if got, _ := Explain(c.err); got != c.want {
			t.Errorf("%v showed as %q, want %q", c.err, got, c.want)
		}
	}
}

// The app offers a smaller retry, and knows a refusal, by code rather than by wording.
func TestAFailedRunCarriesItsCode(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		err  error
		want string
	}{
		{&radiance.HTTPError{Status: 503, Code: "insufficient_memory"}, jobs.ErrorMemory},
		{&radiance.HTTPError{Status: 500, Code: "unsupported", Message: "model 'fixture-model' could not be loaded"}, jobs.ErrorMemory},
		{&radiance.HTTPError{Status: 500, Message: "CUDA out of memory"}, jobs.ErrorMemory},
		{fleet.HeldError{Why: fleet.WaitingForMemory}, jobs.ErrorMemory},
		{Permanent{fmt.Errorf("%w: the provider's own words", ErrContent)}, jobs.ErrorContent},
		{&radiance.HTTPError{Status: 400, Message: "size: must be one of 1024x1024"}, ""},
		{fleet.HeldError{Why: "Loading Fixture"}, ""},
	} {
		if _, got := Explain(c.err); got != c.want {
			t.Errorf("%v has code %q, want %q", c.err, got, c.want)
		}
	}
}
