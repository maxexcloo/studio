package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/maxexcloo/studio/internal/store"
)

// APNS holds plain Apple Push settings; Environment is sandbox or production.
type APNS struct {
	Environment string
	Key         string
	KeyID       string
	TeamID      string
	Topic       string
}

func apnsTransport(cfg APNS, do func(*http.Request) (*http.Response, error), clock func() time.Time) (Sender, error) {
	host := "https://api.push.apple.com"
	if cfg.Environment == "sandbox" {
		host = "https://api.sandbox.push.apple.com"
	}
	key, err := apnsPrivateKey(cfg.Key)
	if err != nil {
		return nil, errors.New("push.apns: expected the key to be an Apple .p8 P-256 private key")
	}
	provider := apnsProvider{key: key, keyID: cfg.KeyID, teamID: cfg.TeamID}
	return func(ctx context.Context, sub store.PushSubscription, message Notification) (Result, error) {
		now := clock()
		token, err := provider.token(now)
		if err != nil {
			return Result{}, err
		}
		var payload struct {
			APS struct {
				Alert struct {
					Title string `json:"title"`
					Body  string `json:"body"`
				} `json:"alert"`
				Badge int    `json:"badge,omitempty"`
				Sound string `json:"sound"`
			} `json:"aps"`
			URL          string `json:"url"`
			ThumbnailURL string `json:"thumbnailUrl,omitempty"`
		}
		payload.APS.Alert.Title, payload.APS.Alert.Body, payload.APS.Sound = message.Title, message.Body, "default"
		payload.APS.Badge = message.Badge
		payload.URL, payload.ThumbnailURL = message.URL, message.ThumbnailURL
		body, err := json.Marshal(payload)
		if err != nil {
			return Result{}, err
		}
		req, err := http.NewRequestWithContext(ctx, "POST", host+"/3/device/"+sub.Endpoint, bytes.NewReader(body))
		if err != nil {
			return Result{}, err
		}
		req.Header.Set("Authorization", "bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("apns-topic", cfg.Topic)
		req.Header.Set("apns-push-type", "alert")
		req.Header.Set("apns-priority", "10")
		req.Header.Set("apns-expiration", strconv.FormatInt(now.Add(10*time.Minute).Unix(), 10))
		res, err := do(req)
		if err != nil {
			return Result{}, err
		}
		defer res.Body.Close()
		result := Result{Status: res.StatusCode}
		if res.StatusCode >= 200 && res.StatusCode < 300 {
			_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
			return result, nil
		}
		var failure struct {
			Reason    string `json:"reason"`
			Timestamp int64  `json:"timestamp"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&failure)
		result.Reason = failure.Reason
		switch {
		case res.StatusCode == http.StatusGone && (failure.Reason == "Unregistered" || failure.Reason == "ExpiredToken"):
			// APNs reports when the token stopped being valid; a newer registration survives.
			result.Expired = failure.Timestamp >= sub.SubscribedAt
		case res.StatusCode == http.StatusBadRequest && (failure.Reason == "BadDeviceToken" || failure.Reason == "DeviceTokenNotForTopic"):
			slog.Warn("APNs rejected a device token, so Studio is removing it; check push.apns.environment matches the app build",
				"environment", cfg.Environment, "reason", failure.Reason)
			result.Expired = true
		}
		return result, nil
	}, nil
}

func apnsPrivateKey(value string) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(value))
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, errors.New("missing PKCS#8 private key")
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	private, ok := key.(*ecdsa.PrivateKey)
	if err != nil || !ok || private.Curve != elliptic.P256() {
		return nil, errors.New("invalid P-256 private key")
	}
	return private, nil
}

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
	signed := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.RegisteredClaims{
		Issuer: p.teamID, IssuedAt: jwt.NewNumericDate(now),
	})
	signed.Header["kid"] = p.keyID
	value, err := signed.SignedString(p.key)
	if err == nil {
		p.value, p.issued = value, now
	}
	return value, err
}
