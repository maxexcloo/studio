package failures

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Permanent marks a failure no rerun gets past, such as a prompt a provider's moderation refused.
type Permanent struct{ Err error }

func (e Permanent) Error() string { return e.Err.Error() }

func (e Permanent) Unwrap() error { return e.Err }

// Recurs reports the failures Studio never runs again by itself, as they would only recur: a
// prompt a provider refused or a source it can't read (Permanent), a result Studio couldn't keep,
// and a request Studio or the generator refused as asked. Every other failure runs again.
func Recurs(err error) bool {
	status := 0
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status = response.Status
	} else if response, ok := errors.AsType[*remote.Error](err); ok {
		// The cloud's, whose moderation refusals its provider has already moved to a local model.
		status = response.Status
	}
	return Has[Permanent](err) || StorageFault(err) || Refusal(err) ||
		status == http.StatusBadRequest || status == http.StatusRequestEntityTooLarge || status == http.StatusUnprocessableEntity
}

// Unloaded reports a run that ended because its model couldn't load, however often it was asked for.
func Unloaded(err error) bool {
	held, ok := errors.AsType[fleet.HeldError](err)
	response, answered := errors.AsType[*radiance.HTTPError](err)
	return fleet.MemoryWait(err) || ok && held.Failed || answered && radiance.LoadFailure(response.Code) != ""
}

// RefusedAsAsked reports a request the generator refused for how it was asked, which the rest of its
// run on that model would likely meet too; a prompt refused for its content says nothing of theirs.
func RefusedAsAsked(err error) bool {
	status, message := 0, ""
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status, message = response.Status, response.Message
	} else if upstream, ok := errors.AsType[*remote.Error](err); ok {
		status, message = upstream.Status, upstream.Message+" "+upstream.Detail
	}
	return status >= http.StatusBadRequest && status < http.StatusInternalServerError && status != http.StatusTooManyRequests &&
		!Has[Permanent](err) && !radiance.ContentError(status, message)
}

// Breaks reports whether a run's failure counts against its model: not a cancel, a request the
// person or Studio refused, one the generator rejected as asked, a prompt left Unwritten or a result Studio couldn't keep. A load the machine was too
// crowded for (`radiance.Crowded`) counts, as its tries are spent by then, and so does a run that
// went silent (nil).
func Breaks(err error) bool {
	if err == nil {
		return true
	}
	status := 0
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status = response.Status
	} else if upstream, ok := errors.AsType[*remote.Error](err); ok {
		status = upstream.Status
	}
	if errors.Is(err, context.Canceled) || Refusal(err) || Has[Permanent](err) || Has[Unwritten](err) || StorageFault(err) {
		return false
	}
	return status == 0 || status >= http.StatusInternalServerError
}

// Refusal reports whether err says why Studio refused a job in words the person can act on.
func Refusal(err error) bool {
	_, feature := errors.AsType[accounts.FeatureError](err)
	_, field := errors.AsType[FieldError](err)
	return errors.Is(err, ErrFinishing) || errors.Is(err, ErrInvalidJob) || errors.Is(err, ErrJobState) ||
		errors.Is(err, ErrLinkedJob) || errors.Is(err, ErrReference) || errors.Is(err, ErrUnknownKind) ||
		errors.Is(err, accounts.ErrForbidden) || errors.Is(err, accounts.ErrModelAccess) ||
		feature || field
}

// Unsaved is a finished result Studio couldn't keep though its data folder works. Making it
// again would only meet the same, and it says nothing of the model.
type Unsaved struct{ Err error }

func (e Unsaved) Error() string { return e.Err.Error() }

func (e Unsaved) Unwrap() error { return e.Err }

// StorageFault reports a failure of Studio's own to keep a result, as against the generator's.
func StorageFault(err error) bool {
	return Has[Unsaved](err) || !Has[Permanent](err) && radiance.FileError(err)
}
