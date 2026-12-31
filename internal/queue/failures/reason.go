// Package failures says why Studio refuses a job or a run fails, in the words everyday screens show,
// and what each failure means for a retry, a switch to another model or the model's own record.
package failures

import (
	"cmp"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"syscall"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// longVoices, outOfMemory, restarting and unknownModel match how Radiance and its engines word failures it gives no
// code. longVoices also reads how many seconds of voice clips the model takes, which no card says.
var (
	longVoices   = regexp.MustCompile(`\bthe references (?:are longer than this model takes|hold more than (\d+(?:\.\d+)?) seconds together)`)
	outOfMemory  = regexp.MustCompile(`(?i)out[ _-]?of[ _-]?memory`)
	restarting   = regexp.MustCompile(`(?i)\b(?:stopping|restarting|shutting down)\b`)
	unknownModel = regexp.MustCompile(`(?i)\b(?:no|unknown) model\b`)
)

// Reason is a failure in Studio's own words, which everyday screens show as they are; Err is what
// was reported, for administrators alone.
type Reason struct {
	Text string
	Err  error
}

func (r Reason) Error() string {
	if r.Err == nil {
		return r.Text
	}
	return r.Text + ": " + r.Err.Error()
}

func (r Reason) Unwrap() error { return r.Err }

// Unwritten is a prompt a text model couldn't rewrite before its job was sent, for the reason Text
// gives. It says nothing of the job's own model, so the job runs again on that model without
// switching and doesn't count against it, and Err unwraps to nothing, or a text model that is out or
// short of memory would read as the job's being so.
type Unwritten struct {
	Text string
	Err  error
}

func (u Unwritten) Error() string { return Reason{u.Text, u.Err}.Error() }

func (u Unwritten) Unwrap() error { return Reason{Text: u.Text} }

// ErrContent is a prompt or result a provider refused for its content.
var ErrContent error = Reason{Text: "The provider refused this for its content"}

// Explain turns a failed run's error into a plain sentence safe for everyday screens and the
// code of a failure the app acts on. A server's own words never show: what isn't known here is
// worded generally, and its report kept for administrators.
func Explain(err error) (reason, code string) {
	response, answered := errors.AsType[*radiance.HTTPError](err)
	switch {
	case errors.Is(err, ErrContent):
		code = jobs.ErrorContent
	case fleet.MemoryWait(err) || answered && outOfMemory.MatchString(response.Message):
		code = jobs.ErrorMemory
	}
	return jobReason(err, response), code
}

func jobReason(err error, response *radiance.HTTPError) string {
	if reason, ok := errors.AsType[Reason](err); ok {
		return reason.Text
	}
	if radiance.Refused(err) {
		return radiance.LoadRefusal
	}
	if response != nil {
		return responseReason(response)
	}
	if held, ok := errors.AsType[fleet.HeldError](err); ok {
		return held.Error()
	}
	switch {
	case errors.Is(err, media.ErrParts):
		return media.ErrParts.Error()
	case errors.Is(err, media.ErrJoin):
		return media.ErrJoin.Error()
	case errors.Is(err, ErrUnknownModel):
		return noModel
	case Refusal(err):
		return cmp.Or(radiance.SafeMessage(err.Error()), refusedRun)
	// These satisfy net.Error, or come wrapped in one, so they go before lost connections.
	case radiance.FileError(err):
		return "Studio could not access the media file"
	case errors.Is(err, context.DeadlineExceeded):
		return "The run timed out"
	case errors.Is(err, context.Canceled):
		return "The run was stopped"
	case Has[*url.Error](err), Has[net.Error](err), errors.Is(err, io.ErrUnexpectedEOF),
		errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.ECONNREFUSED):
		return "Studio could not reach the generator — try again in a moment"
	case Has[*os.SyscallError](err):
		return "Studio could not access the media file"
	case Has[*exec.Error](err), Has[*exec.ExitError](err):
		return "Studio could not process the media file"
	}
	return "Studio could not finish this run — try again or switch models"
}

const (
	noModel    = "That model isn't available right now — try another model"
	refusedRun = "The generator refused this run — check its settings"
)

// refusedSettings word a request Radiance refuses by the setting it names first, as in
// "size: 640x480 is not a size this model makes".
var refusedSettings = map[string]string{
	"guidance_scale":      "This model doesn't take that guidance",
	"loras":               "This model doesn't take one of these LoRAs",
	"num_images":          "This model doesn't make that many images at once",
	"num_inference_steps": "This model doesn't take that step count",
	"scheduler":           "This model doesn't take that scheduler",
	"size":                "This model doesn't make that size — try another size",
	"target":              "This model doesn't make that shape — try another shape",
}

// responseReason words an error Radiance answered with.
func responseReason(response *radiance.HTTPError) string {
	setting, detail, _ := strings.Cut(response.Message, ":")
	switch {
	case radiance.LoadFailure(response.Code) != "":
		return radiance.LoadFailure(response.Code)
	case response.Status == http.StatusTooManyRequests:
		return "The generator is busy right now"
	case outOfMemory.MatchString(response.Message):
		return "Out of memory — other models may hold it; try again shortly"
	case response.Status < 500 && longVoices.MatchString(response.Message):
		if most := longVoices.FindStringSubmatch(response.Message)[1]; most != "" {
			return "The voice clips are too long for this model — use " + most + " seconds or less in all"
		}
		return "The voice clips are too long for this model — use shorter ones"
	case response.Status < 500 && setting == "loras" && strings.Contains(detail, "no local adapter named"):
		return "A LoRA in this request isn't installed"
	case response.Status < 500 && setting == "loras" && strings.Contains(detail, "adapters' modules"):
		return "A LoRA in this request is made for another model"
	case response.Status < 500 && refusedSettings[setting] != "":
		return refusedSettings[setting]
	case response.Status == http.StatusNotFound && unknownModel.MatchString(response.Message):
		return noModel
	case response.Status < 500:
		return refusedRun
	case restarting.MatchString(response.Message):
		return "The model is restarting — try again"
	case response.Status >= http.StatusBadGateway && response.Status <= http.StatusGatewayTimeout:
		return "The generator is temporarily unavailable — try again"
	}
	return "The generator returned an error — try again or switch models"
}

func Has[T error](err error) bool {
	_, ok := errors.AsType[T](err)
	return ok
}
