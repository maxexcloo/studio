package push

import (
	"crypto/ecdh"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store"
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

var ErrInput = errors.New("provide a device ID, label and valid browser push subscription")

func (in SubscribeRequest) Record() (store.PushSubscription, error) {
	s := in.Subscription
	label := strings.TrimSpace(in.Label)
	if !ValidDeviceID(in.DeviceID) || label == "" || utf8.RuneCountInString(label) > 80 ||
		len(s.Endpoint) > 4096 || !validEndpoint(s.Endpoint) {
		return store.PushSubscription{}, ErrInput
	}
	auth, err := decodeKey(s.Keys.Auth)
	if err != nil || len(auth) != 16 {
		return store.PushSubscription{}, ErrInput
	}
	key, err := decodeKey(s.Keys.P256DH)
	if err != nil {
		return store.PushSubscription{}, ErrInput
	}
	if _, err = ecdh.P256().NewPublicKey(key); err != nil {
		return store.PushSubscription{}, ErrInput
	}
	return store.PushSubscription{PushDevice: store.PushDevice{ID: in.DeviceID, Label: label, Provider: store.PushWeb}, Endpoint: s.Endpoint,
		Auth: base64.RawURLEncoding.EncodeToString(auth), P256DH: base64.RawURLEncoding.EncodeToString(key)}, nil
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

// APNSSubscribeRequest's Environment is sandbox for development builds and production for TestFlight and App Store builds.
type APNSSubscribeRequest struct {
	DeviceID    string `json:"deviceId"`
	Environment string `json:"environment"`
	Label       string `json:"label"`
	Token       string `json:"token"`
}

func (in APNSSubscribeRequest) Record() (store.PushSubscription, error) {
	label := strings.TrimSpace(in.Label)
	// Apple device tokens are opaque and can vary in length.
	if !ValidDeviceID(in.DeviceID) || label == "" || utf8.RuneCountInString(label) > 80 ||
		len(in.Token) == 0 || len(in.Token) > 1024 || apnsHosts[in.Environment] == "" {
		return store.PushSubscription{}, errAPNSInput
	}
	if _, err := hex.DecodeString(in.Token); err != nil {
		return store.PushSubscription{}, errAPNSInput
	}
	return store.PushSubscription{
		PushDevice: store.PushDevice{ID: in.DeviceID, Environment: in.Environment, Label: label, Provider: store.PushAPNS},
		Endpoint:   strings.ToLower(in.Token),
	}, nil
}

var errAPNSInput = errors.New("provide a device ID, label, sandbox or production environment and hexadecimal APNs device token")
