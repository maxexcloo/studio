package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/maxexcloo/studio/internal/plugin"
)

// appTopic is the native app's bundle ID, which Apple delivers its notifications by.
const appTopic = "com.excloo.studio"

// apnsHosts is where Apple takes notifications for each environment a build of the app registers in.
var apnsHosts = map[string]string{"production": "https://api.push.apple.com", "sandbox": "https://api.sandbox.push.apple.com"}

// appleAlert is the notification as the native app receives it.
type appleAlert struct {
	APS struct {
		Alert struct {
			Title string `json:"title"`
			Body  string `json:"body"`
		} `json:"alert"`
		Badge  int    `json:"badge,omitempty"`
		Sound  string `json:"sound"`
		Thread string `json:"thread-id,omitempty"`
	} `json:"aps"`
	URL string `json:"url"`
}

// apnsTransport sends to the native app through Apple with the settings' key.
func apnsTransport(cfg settings, key string, do func(*http.Request) (*http.Response, error), clock func() time.Time) (Sender, error) {
	private, err := apnsKey(key)
	if err != nil {
		return nil, err
	}
	provider := apnsProvider{key: private, keyID: cfg.KeyID, teamID: cfg.TeamID}
	return func(ctx context.Context, sub Subscription, message Notification) (Result, error) {
		now := clock()
		token, err := provider.token(now)
		if err != nil {
			return Result{}, err
		}
		var alert appleAlert
		alert.APS.Alert.Title, alert.APS.Alert.Body, alert.APS.Sound = message.Title, message.Body, "default"
		alert.APS.Badge, alert.APS.Thread = message.Badge, message.Tag
		alert.URL = message.URL
		body, err := json.Marshal(alert)
		if err != nil {
			return Result{}, err
		}
		req, err := http.NewRequestWithContext(ctx, "POST", apnsHosts[sub.Environment]+"/3/device/"+sub.Endpoint, bytes.NewReader(body))
		if err != nil {
			return Result{}, err
		}
		req.Header.Set("Authorization", "bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("apns-topic", appTopic)
		req.Header.Set("apns-push-type", "alert")
		req.Header.Set("apns-expiration", strconv.FormatInt(now.Add(10*time.Minute).Unix(), 10))
		// Apple takes a collapse ID of up to 64 bytes.
		if message.Tag != "" && len(message.Tag) <= 64 {
			req.Header.Set("apns-collapse-id", message.Tag)
		}
		res, err := do(req)
		if err != nil {
			return Result{}, err
		}
		defer res.Body.Close()
		result := Result{Status: res.StatusCode}
		if res.StatusCode == http.StatusOK {
			return result, nil
		}
		var failure struct {
			Reason    string `json:"reason"`
			Timestamp int64  `json:"timestamp"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&failure)
		result.Reason = failure.Reason
		switch {
		case res.StatusCode == http.StatusGone:
			// Apple says when the token stopped working, so a newer registration survives.
			result.Expired = failure.Timestamp >= sub.SubscribedAt
		case failure.Reason == "BadDeviceToken" || failure.Reason == "DeviceTokenNotForTopic":
			slog.Warn("Apple refused a device, so Studio forgets it; check its build registered the right environment",
				"environment", sub.Environment, "reason", failure.Reason)
			result.Expired = true
		}
		return result, nil
	}, nil
}

func apnsKey(value string) (*ecdsa.PrivateKey, error) {
	if block, _ := pem.Decode([]byte(value)); block != nil {
		if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
			if private, ok := key.(*ecdsa.PrivateKey); ok && private.Curve == elliptic.P256() {
				return private, nil
			}
		}
	}
	return nil, errors.New("expected the contents of an Apple .p8 key")
}

// apnsProvider signs Studio's requests to Apple, which wants each token used for 20 to 60 minutes.
type apnsProvider struct {
	key           *ecdsa.PrivateKey
	keyID, teamID string

	mu     sync.Mutex
	value  string
	issued time.Time
}

func (p *apnsProvider) token(now time.Time) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.value != "" && now.Sub(p.issued) < 45*time.Minute {
		return p.value, nil
	}
	signed := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.RegisteredClaims{Issuer: p.teamID, IssuedAt: jwt.NewNumericDate(now)})
	signed.Header["kid"] = p.keyID
	value, err := signed.SignedString(p.key)
	if err == nil {
		// Without its monotonic reading, which stops while the computer sleeps as Apple's clock doesn't.
		p.value, p.issued = value, now.Round(0)
	}
	return value, err
}

// AppSubscribeRequest registers the native app on a device. Environment is sandbox for a build run
// from Xcode and production for one from TestFlight.
type AppSubscribeRequest struct {
	DeviceID    string `json:"deviceId"`
	Environment string `json:"environment"`
	Label       string `json:"label"`
	Token       string `json:"token"`
}

var errAppInput error = plugin.InputError("Provide a device ID, label, sandbox or production environment and Apple device token")

func (in AppSubscribeRequest) Record() (Subscription, error) {
	label, ok := deviceLabel(in.DeviceID, in.Label)
	// Apple's device tokens vary in length.
	if _, err := hex.DecodeString(in.Token); err != nil || !ok || in.Token == "" || len(in.Token) > 1024 || apnsHosts[in.Environment] == "" {
		return Subscription{}, errAppInput
	}
	return Subscription{Device: Device{ID: in.DeviceID, Label: label}, Endpoint: strings.ToLower(in.Token), Environment: in.Environment}, nil
}
