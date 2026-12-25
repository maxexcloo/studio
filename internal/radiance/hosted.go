package radiance

import (
	"errors"
	"net/http"
	"regexp"
)

var errNoGateway = &HTTPError{Status: http.StatusNotFound, Upstream: "Cloud gateway", Withheld: true,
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

// refusalReason says why the cloud gateway refused a request, without its raw error; "" for a success
// or a server that is only busy.
func refusalReason(err error) string {
	response, ok := errors.AsType[*HTTPError](err)
	switch {
	case !ok:
		return ""
	case response == errNoGateway, response.Message == BillingErrorMessage:
		return response.Message
	case !response.Withheld:
		if Busy(err) {
			return ""
		}
		return "The cloud provider refused an item"
	}
	switch response.Status {
	case http.StatusUnauthorized:
		return "The cloud gateway doesn't accept Studio's key"
	case http.StatusForbidden:
		return "The cloud gateway doesn't allow Studio's key this embedding model"
	case http.StatusBadGateway, http.StatusGatewayTimeout:
		return GatewayErrorMessage
	}
	return "The cloud gateway can't make embeddings of text and images with this model"
}
