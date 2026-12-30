package failures

import "errors"

var ErrInvalidJob = errors.New("Invalid generation request")

var ErrUnknownModel = errors.New("There is no such model")

// FieldError names the request field a refused job got wrong, as a path such as
// "request.references", so the composer can show the blocker beside it.
type FieldError struct {
	Field string
	Err   error
}

func (e FieldError) Error() string { return e.Err.Error() }

func (e FieldError) Unwrap() error { return e.Err }

var ErrJobState = errors.New("The job cannot be changed in its current state")

var ErrLinkedJob = errors.New("This job belongs to a Dream card or comparison; run it again there")

var ErrUnknownKind = errors.New("Unknown job kind")

var ErrFinishing = errors.New("Job results are being saved")

var ErrReference = errors.New("Choose available references owned by this account")

// ErrSourceGone is the ErrReference of an item that can't run again, as what it was made from is
// deleted.
var ErrSourceGone error = sourceGone{}

type sourceGone struct{}

func (sourceGone) Error() string {
	return "What this was made from has been deleted, so it can't run again"
}

func (sourceGone) Is(target error) bool { return target == ErrReference }

// OrderLostText words an order for kind, an image or video, that was sent but never answered.
func OrderLostText(kind string) string {
	return "Studio lost the connection while ordering this " + kind + ", so it may have been bought — check before trying again"
}

// OrderLost is the failure of a kind's order that was sent but never answered, which only a person
// runs again.
func OrderLost(kind string, err error) error {
	return Permanent{Reason{Text: OrderLostText(kind), Err: err}}
}

var ErrUpscaleUnavailable = errors.New("Upscaling is unavailable")
