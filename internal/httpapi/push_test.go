package httpapi_test

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/push"
	"github.com/maxexcloo/studio/internal/store"
)

func TestPushDevicesAndSettingsAPI(t *testing.T) {
	dir := t.TempDir()
	db, err := store.Open(t.Context(), filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	signer, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(signer)
	if err != nil {
		t.Fatal(err)
	}
	// The service never runs here, so nothing reaches Apple.
	svc, err := push.New(dir, "http://localhost", &push.APNS{KeyID: "fixture-key", TeamID: "fixture-team",
		Topic: "example.studio", Key: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))}, db, hub)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(httpapi.API{DB: db, Auth: accounts, Events: hub, Push: svc}.Handler())
	defer server.Close()
	f := fixture{url: server.URL, client: server.Client()}
	if key := readJSON[push.PublicKey](t, request(t, f, "GET", "/api/push/key", "", nil, 200)); key.PublicKey != svc.Key.PublicKey || key.PublicKey == "" {
		t.Fatal("the public key was not served")
	}
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sub := push.SubscribeRequest{DeviceID: "fixture-device", Label: "Test iPhone", Subscription: push.BrowserSubscription{
		Endpoint: "https://web.push.apple.com/fixture",
		Keys:     push.BrowserKeys{Auth: base64.RawURLEncoding.EncodeToString(make([]byte, 16)), P256DH: base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes())},
	}}
	body, err := json.Marshal(sub)
	if err != nil {
		t.Fatal(err)
	}
	invalid := strings.Replace(string(body), "https://web.push.apple.com/fixture", "http://localhost/private", 1)
	request(t, f, "POST", "/api/push/subscriptions", invalid, nil, 400).Body.Close()
	first := readJSON[store.PushDevice](t, request(t, f, "POST", "/api/push/subscriptions", string(body), nil, 201))
	second := readJSON[store.PushDevice](t, request(t, f, "POST", "/api/push/subscriptions", string(body), nil, 201))
	if first != second || first.ID != sub.DeviceID {
		t.Fatalf("subscription should be idempotent: %+v %+v", first, second)
	}
	list := readJSON[struct{ Devices []map[string]any }](t, request(t, f, "GET", "/api/push/subscriptions", "", nil, 200))
	if len(list.Devices) != 1 || len(list.Devices[0]) != 4 || list.Devices[0]["id"] != sub.DeviceID {
		t.Fatalf("unexpected device list: %+v", list)
	}
	const apns = "/api/push/apns"
	request(t, f, "POST", apns, `{"deviceId":"native-phone","environment":"sandbox","label":"iPhone","token":"ExponentPushToken[example]"}`, nil, 400).Body.Close()
	request(t, f, "POST", apns, `{"deviceId":"native-phone","label":"iPhone","token":"aa0123"}`, nil, 400).Body.Close()
	request(t, f, "POST", apns, `{"deviceId":"native-phone","environment":"development","label":"iPhone","token":"aa0123"}`, nil, 400).Body.Close()
	native := readJSON[store.PushDevice](t, request(t, f, "POST", apns,
		`{"deviceId":"native-phone","environment":"sandbox","label":"iPhone","token":"aa0123"}`, nil, 201))
	if native.ID != "native-phone" || native.Provider != store.PushAPNS || native.Environment != "sandbox" || first.Provider != store.PushWeb {
		t.Fatalf("unexpected registered devices: %+v %+v", first, native)
	}
	native = readJSON[store.PushDevice](t, request(t, f, "POST", apns,
		`{"deviceId":"native-phone","environment":"production","label":"iPhone","token":"aa0123"}`, nil, 201))
	if native.Environment != "production" {
		t.Fatalf("re-registering did not update the environment: %+v", native)
	}
	res := request(t, f, "GET", "/api/push/subscriptions", "", nil, 200)
	listBody, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || !strings.Contains(string(listBody), `"apnsEnabled":true`) ||
		!strings.Contains(string(listBody), `"provider":"apns"`) ||
		!strings.Contains(string(listBody), `"environment":"production"`) || strings.Contains(string(listBody), "aa0123") {
		t.Fatalf("invalid public device listing: %s", listBody)
	}
	request(t, f, "DELETE", "/api/push/subscriptions/"+native.ID, "", nil, 204).Body.Close()
	request(t, f, "POST", "/api/push/seen", "", nil, 204).Body.Close()
	const path = "/api/settings/notifications"
	request(t, f, "PUT", path, `{"jobDone":true,"jobFailed":false,"dreamQuota":true,"dreamPaused":false}`, nil, 200).Body.Close()
	prefs := readJSON[store.PushPreferences](t, request(t, f, "GET", path, "", nil, 200))
	if !prefs.JobDone || prefs.JobFailed || !prefs.DreamQuota || prefs.DreamPaused {
		t.Fatalf("wrong saved preferences: %+v", prefs)
	}
	request(t, f, "DELETE", "/api/push/subscriptions/"+sub.DeviceID, "", nil, 204).Body.Close()
	list = readJSON[struct{ Devices []map[string]any }](t, request(t, f, "GET", "/api/push/subscriptions", "", nil, 200))
	if len(list.Devices) != 0 {
		t.Fatal("unsubscribed device still listed")
	}
}
