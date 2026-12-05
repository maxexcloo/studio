package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAPNSHTTP2Delivery(t *testing.T) {
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(private)
	if err != nil {
		t.Fatal(err)
	}
	cfg := APNS{TeamID: "fixture-team", KeyID: "fixture-key", Topic: "example.studio",
		Key: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))}
	now := time.Now().Truncate(time.Second)
	var tokens []string
	var lostAt int64
	var responseStatus int
	var responseReason string
	host := "api.sandbox.push.apple.com"
	type exchange struct {
		expires int64
		status  int
		reason  string
		lostAt  int64
	}
	requests := make(chan exchange, 1)
	fake := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		step := <-requests
		if r.ProtoMajor != 2 || r.Method != "POST" || r.URL.Path != "/3/device/aa01" ||
			r.Header.Get("apns-topic") != cfg.Topic || r.Header.Get("apns-push-type") != "alert" ||
			r.Header.Get("apns-expiration") != fmt.Sprint(step.expires) {
			t.Error("unexpected APNs request")
		}
		var payload struct {
			APS struct {
				Alert struct{ Title, Body string }
				Badge int
				Sound string
			}
			URL          string
			ThumbnailURL string
		}
		err := json.NewDecoder(r.Body).Decode(&payload)
		if err != nil || payload.APS.Alert.Title != "Ready" || payload.APS.Alert.Body != "Your video is ready" || payload.APS.Sound != "default" || payload.APS.Badge != 3 ||
			payload.URL != "/jobs/23" || payload.ThumbnailURL != "/api/media/44/thumb" {
			t.Errorf("unexpected APNs alert: %+v %v", payload, err)
		}
		if step.status != 0 {
			w.WriteHeader(step.status)
			fmt.Fprintf(w, `{"reason":%q,"timestamp":%d}`, step.reason, step.lostAt)
		}
	}))
	fake.EnableHTTP2 = true
	fake.StartTLS()
	defer fake.Close()

	local, err := url.Parse(fake.URL)
	if err != nil {
		t.Fatal(err)
	}
	client := fake.Client()
	send, err := apnsTransport(cfg, func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != host {
			t.Errorf("wrong APNs environment: %s", r.URL.Host)
		}
		wire := strings.TrimPrefix(r.Header.Get("Authorization"), "bearer ")
		claims := &jwt.RegisteredClaims{}
		token, err := jwt.ParseWithClaims(wire, claims, func(token *jwt.Token) (any, error) {
			if token.Header["kid"] != cfg.KeyID {
				t.Error("wrong APNs key ID")
			}
			return &private.PublicKey, nil
		}, jwt.WithValidMethods([]string{"ES256"}), jwt.WithIssuer(cfg.TeamID))
		if err != nil || !token.Valid || claims.IssuedAt == nil || now.Sub(claims.IssuedAt.Time) >= 45*time.Minute {
			t.Errorf("invalid APNs provider token: %v", err)
		}
		tokens = append(tokens, wire)
		r.URL.Scheme, r.URL.Host = local.Scheme, local.Host
		requests <- exchange{now.Add(10 * time.Minute).Unix(), responseStatus, responseReason, lostAt}
		return client.Do(r)
	}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	device := store.PushSubscription{PushDevice: store.PushDevice{Environment: "sandbox", SubscribedAt: now.UnixMilli()}, Endpoint: "aa01"}
	message := Notification{Title: "Ready", Body: "Your video is ready", URL: "/jobs/23", ThumbnailURL: "/api/media/44/thumb", Badge: 3}
	deliver := func(want Result) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		result, err := send(ctx, device, message)
		if result != want || err != nil {
			t.Fatalf("APNs result = %+v, error = %v", result, err)
		}
	}
	deliver(Result{Status: 200})
	device.Environment, host = "production", "api.push.apple.com"
	deliver(Result{Status: 200})
	device.Environment, host = "sandbox", "api.sandbox.push.apple.com"
	now = now.Add(30 * time.Minute)
	deliver(Result{Status: 200})
	now = now.Add(15 * time.Minute)
	deliver(Result{Status: 200})
	if tokens[0] != tokens[1] || tokens[1] != tokens[2] || tokens[2] == tokens[3] {
		t.Fatal("the provider token was not reused and rotated")
	}
	responseStatus, responseReason = http.StatusGone, "Unregistered"
	lostAt = device.SubscribedAt - 1
	deliver(Result{Reason: "Unregistered", Status: 410})
	lostAt = device.SubscribedAt
	deliver(Result{Expired: true, Reason: "Unregistered", Status: 410})
	responseStatus, responseReason = http.StatusBadRequest, "BadDeviceToken"
	deliver(Result{Expired: true, Reason: "BadDeviceToken", Status: 400})
	responseReason = "DeviceTokenNotForTopic"
	deliver(Result{Expired: true, Reason: "DeviceTokenNotForTopic", Status: 400})
	responseStatus, responseReason = http.StatusTooManyRequests, "TooManyRequests"
	deliver(Result{Reason: "TooManyRequests", Status: 429})
}

func TestAPNSRegistrationProtectsDeviceOwnershipAndRenewal(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir()+"/studio.sqlite")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.SignIn(ctx, "first", "First", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	record, err := (APNSSubscribeRequest{DeviceID: "first-phone", Label: "iPhone", Environment: "sandbox", Token: "AA01"}).Record()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.SavePushSubscription(ctx, owner.ID, record); err != nil {
		t.Fatal(err)
	}
	old, err := db.PushSubscriptions(ctx, owner.ID)
	if err != nil || len(old) != 1 || old[0].Endpoint != "aa01" || old[0].Environment != "sandbox" {
		t.Fatalf("APNs token was not saved in canonical form: %v", err)
	}
	if _, err := db.SavePushSubscription(ctx, owner.ID, record); err != nil {
		t.Fatal(err)
	}
	if err := db.ExpirePushSubscription(ctx, owner.ID, old[0]); err != nil {
		t.Fatal(err)
	}
	current, err := db.PushSubscriptions(ctx, owner.ID)
	if err != nil || len(current) != 1 {
		t.Fatalf("a stale response expired the renewed subscription: %v", err)
	}
	moved := record
	moved.ID = "other-phone"
	if _, err := db.SavePushSubscription(ctx, other.ID, moved); err != nil {
		t.Fatal(err)
	}
	current, err = db.PushSubscriptions(ctx, owner.ID)
	if err != nil || len(current) != 0 {
		t.Fatalf("moving the installation kept the previous account subscribed: %v", err)
	}
	current, err = db.PushSubscriptions(ctx, other.ID)
	if err != nil || len(current) != 1 || current[0].ID != moved.ID {
		t.Fatalf("the new account did not get its device: %v", err)
	}
}
