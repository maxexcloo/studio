package radiance

import (
	"errors"
	"net/http"
	"regexp"
)

// ErrNoGateway is an embedding asked of a cloud model while the Cloud plugin serves none.
var ErrNoGateway = &HTTPError{Status: http.StatusNotFound, Upstream: "Cloud gateway", Withheld: true,
	Message: "The Cloud plugin's text gateway is off"}

// unserved matches the messages of a gateway that can't serve a model or modality at all, which
// Bifrost sends with a 400 or 500 like any other failure.
var unserved = regexp.MustCompile(`(?i)\bnot supported by\b|does not support|unsupported embedding|failed to get config for provider|no keys? found|api key`)

// withhold marks an embedding error that is about the gateway, its key or its model, not about what
// was embedded: every item would meet it, so none should count it.
func withhold(err error) error {
	response, ok := errors.AsType[*HTTPError](err)
	if !ok || ContentError(response.Status, response.Message) && !unserved.MatchString(response.Message) {
		return err
	}
	switch response.Status {
	case http.StatusUnauthorized, http.StatusPaymentRequired, http.StatusForbidden, http.StatusNotFound,
		http.StatusNotImplemented, http.StatusBadGateway, http.StatusGatewayTimeout:
		response.Withheld = true
	default:
		response.Withheld = unserved.MatchString(response.Message) || response.Message == BillingErrorMessage
	}
	return err
}
