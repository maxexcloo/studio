package radiance

import (
	"errors"
	"regexp"
)

// ErrRefused is a reply a provider's content filter stopped.
var ErrRefused = errors.New("The text model's provider refused the request")

var refusalError = regexp.MustCompile(`(?i)content|policy|safety|moderat|filter`)

// ContentError reports whether an error response refuses a request for its content.
func ContentError(status int, message string) bool {
	return (status == 400 || status == 403 || status == 451) && RefusesContent(message)
}

// RefusesContent reports whether a refusal's words say it was for the request's content.
func RefusesContent(message string) bool { return refusalError.MatchString(message) }
