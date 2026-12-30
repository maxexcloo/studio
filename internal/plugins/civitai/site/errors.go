package site

import (
	"errors"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
)

// Failed is an upstream failure's answer, telling the account when Civitai is limiting requests or
// refused the API key.
func Failed(err error, message string) error {
	if errors.Is(err, ErrBusy) {
		return plugin.Refuse(503, err.Error())
	}
	if upstream, ok := errors.AsType[*remote.Error](err); ok && (upstream.Status == 401 || upstream.Status == 403) {
		return plugin.Refuse(502, "Civitai refused the request; check the Civitai API key")
	}
	return plugin.Refuse(502, message)
}

// Unread is Failed for one record, which Civitai may not have.
func Unread(err error, missing, message string) error {
	if NotFound(err) {
		return plugin.Refuse(404, missing)
	}
	return Failed(err, message)
}

// NotFound is Civitai's 404, which for a listing's creator means nothing matches.
func NotFound(err error) bool {
	upstream, ok := errors.AsType[*remote.Error](err)
	return ok && upstream.Status == 404
}

// Refused reports whether Civitai turned a request down for what it asked, rather than for the
// key, its limits or a fault of Civitai's own.
func Refused(err error) bool {
	upstream, ok := errors.AsType[*remote.Error](err)
	return ok && (upstream.Status == 400 || upstream.Status == 404 || upstream.Status == 409 || upstream.Status == 422)
}
