package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestAppDelivery(t *testing.T) {
	t.Parallel()
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(private)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Second)
	var tokens []string
	status, answer := http.StatusOK, ""
	key := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	send, err := apnsTransport(settings{KeyID: "fixture-key", TeamID: "fixture-team"}, key, func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "https://api.sandbox.push.apple.com/3/device/aa01" || r.Header.Get("apns-topic") != "com.excloo.studio" ||
			r.Header.Get("apns-push-type") != "alert" || r.Header.Get("apns-collapse-id") != "job.done-4" {
			t.Errorf("unexpected request to %s: %v", r.URL, r.Header)
		}
		wire := strings.TrimPrefix(r.Header.Get("Authorization"), "bearer ")
		token, err := jwt.ParseWithClaims(wire, &jwt.RegisteredClaims{}, func(*jwt.Token) (any, error) { return &private.PublicKey, nil },
			jwt.WithValidMethods([]string{"ES256"}), jwt.WithIssuer("fixture-team"))
		if err != nil || token.Header["kid"] != "fixture-key" {
			t.Errorf("bad provider token: %v", err)
		}
		tokens = append(tokens, wire)
		var alert appleAlert
		if err := json.NewDecoder(r.Body).Decode(&alert); err != nil || alert.APS.Alert.Title != "Ready" || alert.APS.Badge != 3 || alert.URL != "/images/9" {
			t.Errorf("unexpected alert %+v: %v", alert, err)
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(answer))}, nil
	}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	record, err := AppSubscribeRequest{DeviceID: "fixture-phone", Label: "iPhone", Environment: "sandbox", Token: "AA01"}.Record()
	if err != nil {
		t.Fatal(err)
	}
	record.SubscribedAt = 1000
	deliver := func(want Result) {
		t.Helper()
		got, err := send(t.Context(), record, Notification{Title: "Ready", Body: "Your image is ready", URL: "/images/9", Badge: 3, Tag: "job.done-4"})
		if err != nil || got != want {
			t.Fatalf("sent with %+v, want %+v: %v", got, want, err)
		}
	}
	deliver(Result{Status: 200})
	now = now.Add(30 * time.Minute)
	deliver(Result{Status: 200})
	now = now.Add(20 * time.Minute)
	deliver(Result{Status: 200})
	if tokens[0] != tokens[1] || tokens[1] == tokens[2] {
		t.Fatal("the provider token wasn't reused, then renewed")
	}
	// A device that registered again since Apple lost its old token stays.
	status, answer = http.StatusGone, `{"reason":"Unregistered","timestamp":999}`
	deliver(Result{Status: 410, Reason: "Unregistered"})
	answer = `{"reason":"Unregistered","timestamp":1000}`
	deliver(Result{Status: 410, Reason: "Unregistered", Expired: true})
	status, answer = http.StatusBadRequest, `{"reason":"BadDeviceToken"}`
	deliver(Result{Status: 400, Reason: "BadDeviceToken", Expired: true})
	status, answer = http.StatusTooManyRequests, `{"reason":"TooManyRequests"}`
	deliver(Result{Status: 429, Reason: "TooManyRequests"})

	if _, err := apnsTransport(settings{}, "not a key", nil, nil); err == nil {
		t.Fatal("took something other than a key")
	}
}

// An account's browsers and app each hear through their own service, and the app only with Apple's key.
func TestDeliveryPicksEachDevicesService(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testsqlite.OpenStore(t)
	account, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	s := newService(t.TempDir(), "https://studio.example", db, func(int64) bool { return false })
	if err := s.records.setPreferences(ctx, account.ID, Preferences{ChatReply: true}); err != nil {
		t.Fatal(err)
	}
	app, err := AppSubscribeRequest{DeviceID: "fixture-app", Label: "iPhone", Environment: "production", Token: "aa01"}.Record()
	if err != nil {
		t.Fatal(err)
	}
	for _, sub := range []Subscription{testSubscription(t, "fixture-web"), app} {
		if _, err := s.records.save(ctx, account.ID, sub); err != nil {
			t.Fatal(err)
		}
	}
	var sent []string
	service := func(name string) Sender {
		return func(_ context.Context, sub Subscription, _ Notification) (Result, error) {
			sent = append(sent, name+" "+sub.ID)
			return Result{Status: 200}, nil
		}
	}
	s.send = service("web")
	s.deliver(ctx, pending{account.ID, "chat.reply", Notification{}})
	s.apns = service("apple")
	s.deliver(ctx, pending{account.ID, "chat.reply", Notification{}})
	slices.Sort(sent)
	if !slices.Equal(sent, []string{"apple fixture-app", "web fixture-web", "web fixture-web"}) {
		t.Fatalf("sent %v", sent)
	}
}
