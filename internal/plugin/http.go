package plugin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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

func Internal(w http.ResponseWriter, err error) {
	// A request its client left isn't Studio's error.
	if !errors.Is(err, context.Canceled) {
		slog.Error("Studio HTTP request", "error", err)
	}
	Problem(w, http.StatusInternalServerError, "Studio could not complete the request")
}

// Respond answers the errors Studio's features share, naming a missing record with notFound,
// and reports whether err is nil. A feature answers its own errors before calling it. A refused
// request field is named as the body's field.
func Respond(w http.ResponseWriter, err error, notFound string) bool {
	status := http.StatusInternalServerError
	switch {
	case err == nil:
		return true
	case errors.Is(err, sql.ErrNoRows):
		Problem(w, http.StatusNotFound, notFound)
		return false
	case hasType[*radiance.HTTPError](err):
		Upstream(w, err)
		return false
	case errors.Is(err, queue.ErrJobState), errors.Is(err, queue.ErrLinkedJob), errors.Is(err, queue.ErrFinishing), hasType[ConflictError](err):
		status = http.StatusConflict
	case errors.Is(err, store.ErrForbidden), errors.Is(err, store.ErrModelAccess), hasType[store.FeatureError](err):
		status = http.StatusForbidden
	case queue.Refusal(err), errors.Is(err, ErrToolArguments), hasType[ToolError](err), hasType[InputError](err):
		status = http.StatusBadRequest
	case errors.Is(err, queue.ErrUpscaleUnavailable):
		status = http.StatusServiceUnavailable
	default:
		Internal(w, err)
		return false
	}
	body := map[string]string{"error": err.Error()}
	if field, ok := errors.AsType[queue.FieldError](err); ok {
		body["field"] = field.Field
	}
	JSON(w, status, body)
	return false
}

func hasType[T error](err error) bool {
	_, ok := errors.AsType[T](err)
	return ok
}

// Upstream answers a failed Radiance call without leaking internal paths, addresses or credentials:
// safe refusals (4xx) pass through as they stand, 503 while a model cannot be served yet, 424 when
// Radiance cannot be reached at all (unlike the gateway's 502, 503 and 504, which the web client
// retries as a Studio restart), and any other failure as 502.
func Upstream(w http.ResponseWriter, err error) {
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status := http.StatusBadGateway
		if response.Status >= 400 && response.Status < 500 || response.Status == http.StatusServiceUnavailable {
			status = response.Status
		}
		if radiance.Refused(err) {
			Problem(w, status, radiance.LoadRefusal)
			return
		}
		if reason := radiance.LoadFailure(response.Code); reason != "" {
			Problem(w, status, reason)
			return
		}
		safe := radiance.SafeMessage(response.Message)
		if response.Status >= 500 || (response.Message != "" && safe == "") {
			slog.Warn("Radiance request", "status", response.Status, "error", err)
		}
		switch {
		case response.Status >= 400 && response.Status < 500:
			if safe == "" {
				if response.Status == http.StatusTooManyRequests {
					safe = "Radiance is busy right now"
				} else {
					safe = "Radiance refused the request"
				}
			}
			Problem(w, response.Status, safe)
		case response.Status == http.StatusServiceUnavailable:
			if safe == "" {
				safe = "Radiance is temporarily unavailable"
			}
			Problem(w, response.Status, safe)
		default:
			Problem(w, http.StatusBadGateway, "Radiance could not complete the request")
		}
		return
	}
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		Problem(w, http.StatusGatewayTimeout, "Radiance did not answer in time")
	case hasType[*net.OpError](err):
		Problem(w, http.StatusFailedDependency, "Radiance isn't answering")
	default:
		slog.Warn("Radiance request", "error", err)
		Problem(w, http.StatusBadGateway, "Radiance could not complete the request")
	}
}

// Downloads answers whether an account may manage model files, answering the request itself
// when it may not.
func (s Services) Downloads(w http.ResponseWriter, a store.Account) bool {
	switch {
	case a.Role != store.Administrator:
		Problem(w, http.StatusForbidden, "Administrator access required")
	case s.Agent == nil:
		Problem(w, http.StatusServiceUnavailable, "Model downloads are unavailable")
	default:
		return true
	}
	return false
}

// DownloadFailed answers a failed studio-agent call with its refusal (4xx) as it stands, and any
// other failure, including a rejected Studio key, as 502.
func DownloadFailed(w http.ResponseWriter, err error) {
	if refusal, ok := errors.AsType[*agent.Error](err); ok && refusal.Status >= 400 && refusal.Status < 500 && refusal.Status != http.StatusUnauthorized {
		Problem(w, refusal.Status, refusal.Message)
		return
	}
	slog.Warn("studio-agent request", "error", err)
	Problem(w, http.StatusBadGateway, "Studio Agent could not complete the request")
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
