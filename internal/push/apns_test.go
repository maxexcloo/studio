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
	"github.com/maxexcloo/studio/internal/config"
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
	cfg := config.APNS{TeamID: "fixture-team", KeyID: "fixture-key", Topic: "example.studio",
		Environment: "sandbox", KeyEnv: "STUDIO_TEST_APNS_KEY", Key: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))}
	now := time.Now().Truncate(time.Second)
	var tokens []string
	var lostAt int64
	var responseStatus int
	type exchange struct {
		expires int64
		status  int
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
			APS          struct{ Alert struct{ Title, Body string } }
			URL          string
			ThumbnailURL string
		}
		err := json.NewDecoder(r.Body).Decode(&payload)
		if err != nil || payload.APS.Alert.Title != "Ready" || payload.APS.Alert.Body != "Your video is ready" ||
			payload.URL != "/jobs/23" || payload.ThumbnailURL != "/api/media/44/thumb" {
			t.Errorf("unexpected APNs alert: %+v %v", payload, err)
		}
		if step.status != 0 {
			w.WriteHeader(step.status)
			fmt.Fprintf(w, `{"reason":"Unregistered","timestamp":%d}`, step.lostAt)
		}
	}))
	fake.EnableHTTP2 = true
	fake.StartTLS()
	defer fake.Close()

	local, err := url.Parse(fake.URL)
	if err != nil {
		t.Fatal(err)
	}
	client := apnsHTTPClient()
	roots := x509.NewCertPool()
	roots.AddCert(fake.Certificate())
	client.Transport.(*http.Transport).TLSClientConfig.RootCAs = roots
	defer client.CloseIdleConnections()
	send, err := apnsTransport(cfg, func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "api.sandbox.push.apple.com" {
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
		requests <- exchange{now.Add(10 * time.Minute).Unix(), responseStatus, lostAt}
		return client.Do(r)
	}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	device := store.PushSubscription{PushDevice: store.PushDevice{SubscribedAt: now.UnixMilli()}, Endpoint: "aa01"}
	message := Notification{Title: "Ready", Body: "Your video is ready", URL: "/jobs/23", ThumbnailURL: "/api/media/44/thumb"}
	deliver := func(want int, wantErr bool) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		status, err := send(ctx, device, message)
		if status != want || (err != nil) != wantErr {
			t.Fatalf("APNs status = %d, error = %v", status, err)
		}
	}
	deliver(200, false)
	now = now.Add(30 * time.Minute)
	deliver(200, false)
	now = now.Add(15 * time.Minute)
	deliver(200, false)
	if tokens[0] != tokens[1] || tokens[1] == tokens[2] {
		t.Fatal("the provider token was not reused and rotated")
	}
	responseStatus = http.StatusGone
	lostAt = device.SubscribedAt - 1
	deliver(410, true)
	lostAt = device.SubscribedAt
	deliver(410, false)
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
	record, err := (APNSSubscribeRequest{DeviceID: "first-phone", Label: "iPhone", Token: "AA01"}).Record()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.SavePushSubscription(ctx, owner.ID, record); err != nil {
		t.Fatal(err)
	}
	old, err := db.PushSubscriptions(ctx, owner.ID)
	if err != nil || len(old) != 1 || old[0].Endpoint != "aa01" {
		t.Fatalf("APNs token was not saved in canonical form: %v", err)
	}
	imposter := record
	imposter.ID = "other-phone"
	if _, err := db.SavePushSubscription(ctx, other.ID, imposter); err != store.ErrPushEndpointConflict {
		t.Fatalf("an unrelated installation claimed the existing token: %v", err)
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
	if _, err := db.SavePushSubscription(ctx, other.ID, record); err != nil {
		t.Fatal(err)
	}
	current, err = db.PushSubscriptions(ctx, owner.ID)
	if err != nil || len(current) != 0 {
		t.Fatalf("moving the installation kept the previous account subscribed: %v", err)
	}
	current, err = db.PushSubscriptions(ctx, other.ID)
	if err != nil || len(current) != 1 || current[0].ID != record.ID {
		t.Fatalf("the new account did not get its device: %v", err)
	}
}
