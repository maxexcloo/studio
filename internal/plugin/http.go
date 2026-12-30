package plugin

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func Problem(w http.ResponseWriter, status int, message string) {
	JSON(w, status, map[string]string{"error": message})
}

// InputError is a refused request, answered 400 with its text.
type InputError string

func (e InputError) Error() string { return string(e) }

// ConflictError is a request the record's current state refuses, answered 409 with its text.
type ConflictError string

func (e ConflictError) Error() string { return string(e) }

// incomplete is what a route says of an error that isn't the caller's to know.
const incomplete = "Studio could not complete the request"

func Internal(w http.ResponseWriter, err error) {
	// A request its client left isn't Studio's error.
	if !errors.Is(err, context.Canceled) {
		slog.Error("Studio HTTP request", "error", err)
	}
	Problem(w, http.StatusInternalServerError, incomplete)
}

// Respond answers the errors Studio's features share, naming a missing record with notFound,
// and reports whether err is nil. A feature answers its own errors before calling it. A refused
// request field is named as the body's field.
func Respond(w http.ResponseWriter, err error, notFound string) bool {
	if err == nil {
		return true
	}
	status, message := answer(Missing(err, notFound))
	if status == 0 {
		Internal(w, err)
		return false
	}
	body := map[string]string{"error": message}
	if field, ok := errors.AsType[failures.FieldError](err); ok {
		body["field"] = field.Field
	}
	JSON(w, status, body)
	return false
}

// answer is the status and words of an error Studio's features share, 0 for any other.
func answer(err error) (int, string) {
	status := 0
	switch {
	case hasType[ToolError](err):
		refused, _ := errors.AsType[ToolError](err)
		status = cmp.Or(refused.Status, http.StatusBadRequest)
	case hasType[failure](err):
		failed, _ := errors.AsType[failure](err)
		return failed.status, failed.message
	case hasType[*radiance.HTTPError](err), radiance.MadeWay(err):
		return answer(UpstreamError(err))
	case errors.Is(err, failures.ErrJobState), errors.Is(err, failures.ErrLinkedJob), errors.Is(err, failures.ErrFinishing), hasType[ConflictError](err):
		status = http.StatusConflict
	case errors.Is(err, accounts.ErrForbidden), errors.Is(err, accounts.ErrModelAccess), hasType[accounts.FeatureError](err):
		status = http.StatusForbidden
	case failures.Refusal(err), errors.Is(err, ErrToolArguments), hasType[InputError](err):
		status = http.StatusBadRequest
	case errors.Is(err, failures.ErrUpscaleUnavailable):
		status = http.StatusServiceUnavailable
	default:
		return 0, ""
	}
	return status, err.Error()
}

// Words are what Respond answers for an error, for one told outside a route.
func Words(err error) string {
	if status, message := answer(err); status != 0 {
		return message
	}
	return incomplete
}

func hasType[T error](err error) bool {
	_, ok := errors.AsType[T](err)
	return ok
}

// Upstream answers a failed Radiance call as UpstreamError names it.
func Upstream(w http.ResponseWriter, err error) { Respond(w, UpstreamError(err), "") }

// UpstreamError is a failed Radiance call's answer without its internal paths, addresses or
// credentials: safe refusals (4xx) pass through as they stand, 503 while a model cannot be served
// yet, 424 when Radiance cannot be reached at all (unlike the gateway's 502, 503 and 504, which the
// web client retries as a Studio restart), and any other failure as 502.
func UpstreamError(err error) error {
	if err == nil {
		return nil
	}
	if radiance.MadeWay(err) {
		return Refuse(http.StatusServiceUnavailable, radiance.MadeWayReason)
	}
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status := http.StatusBadGateway
		if response.Status >= 400 && response.Status < 500 || response.Status == http.StatusServiceUnavailable {
			status = response.Status
		}
		if radiance.Refused(err) {
			return Refuse(status, radiance.LoadRefusal)
		}
		if reason := radiance.LoadFailure(response.Code); reason != "" {
			return Refuse(status, reason)
		}
		safe := radiance.SafeMessage(response.Message)
		if response.Status >= 500 || (response.Message != "" && safe == "") {
			slog.Warn("Radiance request", "status", response.Status, "error", err)
		}
		switch {
		case response.Status == http.StatusTooManyRequests:
			return Refuse(status, cmp.Or(safe, "Radiance is busy right now"))
		case response.Status >= 400 && response.Status < 500:
			return Refuse(status, cmp.Or(safe, "Radiance refused the request"))
		case response.Status == http.StatusServiceUnavailable:
			return Refuse(status, cmp.Or(safe, "Radiance is temporarily unavailable"))
		}
		return Refuse(status, "Radiance could not complete the request")
	}
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return Refuse(http.StatusGatewayTimeout, "Radiance did not answer in time")
	case hasType[*net.OpError](err):
		return Refuse(http.StatusFailedDependency, "Radiance isn't answering")
	}
	slog.Warn("Radiance request", "error", err)
	return Refuse(http.StatusBadGateway, "Radiance could not complete the request")
}

// MayManageFiles refuses an account that may not manage model files.
func (s Services) MayManageFiles(a accounts.Account) error {
	switch {
	case a.Role != accounts.Administrator:
		return Refuse(http.StatusForbidden, "Administrator access required")
	case s.Agent == nil:
		return Refuse(http.StatusServiceUnavailable, "Model downloads are unavailable")
	}
	return nil
}

// DownloadError is a failed studio-agent call's answer: its refusal (4xx) as it stands, and any
// other failure, including a rejected Studio key, as 502.
func DownloadError(err error) error {
	if err == nil {
		return nil
	}
	if refusal, ok := errors.AsType[*agent.Error](err); ok && refusal.Status >= 400 && refusal.Status < 500 && refusal.Status != http.StatusUnauthorized {
		return Refuse(refusal.Status, refusal.Message)
	}
	slog.Warn("studio-agent request", "error", err)
	return Refuse(http.StatusBadGateway, "Studio Agent could not complete the request")
}

// PathID reads a positive integer path value, answering 400 when it is not one.
func PathID(w http.ResponseWriter, r *http.Request, name, label string) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || id < 1 {
		Problem(w, http.StatusBadRequest, "Invalid "+label+" ID")
		return 0, false
	}
	return id, true
}

func Decode(w http.ResponseWriter, r *http.Request, v any) bool {
	return DecodeLimit(w, r, v, 256<<10)
}

func DecodeLimit(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || !errors.Is(d.Decode(new(any)), io.EOF) {
		Problem(w, http.StatusBadRequest, "Invalid JSON request")
		return false
	}
	return true
}
