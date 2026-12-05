package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/store"
)

func APNS(cfg *config.APNS) (Sender, error) {
	if cfg == nil {
		return nil, nil
	}
	return apnsTransport(*cfg, apnsHTTPClient().Do, time.Now)
}

func apnsHTTPClient() *http.Client {
	protocols := &http.Protocols{}
	protocols.SetHTTP2(true)
	return &http.Client{
		Transport: &http.Transport{Protocols: protocols, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12},
			IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 5 * time.Second},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func apnsTransport(cfg config.APNS, do func(*http.Request) (*http.Response, error), clock func() time.Time) (Sender, error) {
	var host string
	switch cfg.Environment {
	case "sandbox":
		host = "https://api.sandbox.push.apple.com"
	case "production":
		host = "https://api.push.apple.com"
	default:
		return nil, errors.New("push.apns.environment: expected sandbox or production")
	}

	key, err := apnsPrivateKey(cfg.Key)
	if err != nil {
		return nil, fmt.Errorf("push.apns.key-env (%s): expected an Apple .p8 P-256 private key", cfg.KeyEnv)
	}
	provider := apnsProvider{key: key, keyID: cfg.KeyID, teamID: cfg.TeamID}
	return func(ctx context.Context, sub store.PushSubscription, message Notification) (int, error) {
		now := clock()
		token, err := provider.token(now)
		if err != nil {
			return 0, err
		}
		var payload struct {
			APS struct {
				Alert struct {
					Title string `json:"title"`
					Body  string `json:"body"`
				} `json:"alert"`
			} `json:"aps"`
			URL          string `json:"url"`
			ThumbnailURL string `json:"thumbnailUrl,omitempty"`
		}
		payload.APS.Alert.Title, payload.APS.Alert.Body = message.Title, message.Body
		payload.URL, payload.ThumbnailURL = message.URL, message.ThumbnailURL
		body, err := json.Marshal(payload)
		if err != nil {
			return 0, err
		}
		req, err := http.NewRequestWithContext(ctx, "POST", host+"/3/device/"+sub.Endpoint, bytes.NewReader(body))
		if err != nil {
			return 0, err
		}
		req.Header.Set("Authorization", "bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("apns-topic", cfg.Topic)
		req.Header.Set("apns-push-type", "alert")
		req.Header.Set("apns-priority", "10")
		req.Header.Set("apns-expiration", strconv.FormatInt(now.Add(10*time.Minute).Unix(), 10))
		res, err := do(req)
		if err != nil {
			return 0, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusGone {
			_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
			return res.StatusCode, nil
		}
		var failure struct {
			Reason    string `json:"reason"`
			Timestamp int64  `json:"timestamp"`
		}
		err = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&failure)
		if err != nil || failure.Reason != "Unregistered" && failure.Reason != "ExpiredToken" ||
			failure.Timestamp < sub.SubscribedAt {
			return res.StatusCode, errors.New("APNs did not confirm this registration has expired")
		}
		return res.StatusCode, nil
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
