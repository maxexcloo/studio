package push

import (
	"crypto/ecdh"
	"encoding/base64"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
)

type BrowserSubscription struct {
	Endpoint       string      `json:"endpoint"`
	ExpirationTime *float64    `json:"expirationTime,omitempty"`
	Keys           BrowserKeys `json:"keys"`
}

type BrowserKeys struct {
	Auth   string `json:"auth"`
	P256DH string `json:"p256dh"`
}

type SubscribeRequest struct {
	DeviceID     string              `json:"deviceId"`
	Label        string              `json:"label"`
	Subscription BrowserSubscription `json:"subscription"`
}

var ErrInput error = plugin.InputError("Provide a device ID, label and valid browser push subscription")

func (in SubscribeRequest) Record() (Subscription, error) {
	s := in.Subscription
	label, ok := deviceLabel(in.DeviceID, in.Label)
	if !ok || len(s.Endpoint) > 4096 || !validEndpoint(s.Endpoint) {
		return Subscription{}, ErrInput
	}
	auth, err := decodeKey(s.Keys.Auth)
	if err != nil || len(auth) != 16 {
		return Subscription{}, ErrInput
	}
	key, err := decodeKey(s.Keys.P256DH)
	if err != nil {
		return Subscription{}, ErrInput
	}
	if _, err = ecdh.P256().NewPublicKey(key); err != nil {
		return Subscription{}, ErrInput
	}
	return Subscription{ID: in.DeviceID, Label: label, Endpoint: s.Endpoint,
		Auth: base64.RawURLEncoding.EncodeToString(auth), P256DH: base64.RawURLEncoding.EncodeToString(key)}, nil
}

// deviceLabel is a device's name as Settings lists it, and whether it and the device's ID are valid.
func deviceLabel(id, label string) (string, bool) {
	label = strings.TrimSpace(label)
	return label, ValidDeviceID(id) && label != "" && utf8.RuneCountInString(label) <= 80
}

func ValidDeviceID(id string) bool {
	if len(id) < 8 || len(id) > 80 {
		return false
	}
	for _, v := range id {
		if !(v >= 'a' && v <= 'z' || v >= 'A' && v <= 'Z' || v >= '0' && v <= '9' || v == '-' || v == '_') {
			return false
		}
	}
	return true
}

func decodeKey(key string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(key, "="))
}

func validEndpoint(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.Fragment != "" || u.Port() != "" || u.Path == "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "fcm.googleapis.com" || host == "android.googleapis.com" ||
		strings.HasSuffix(host, ".push.services.mozilla.com") || host == "push.services.mozilla.com" ||
		strings.HasSuffix(host, ".push.apple.com") || strings.HasSuffix(host, ".notify.windows.com") ||
		strings.HasSuffix(host, ".wns.windows.com")
}
