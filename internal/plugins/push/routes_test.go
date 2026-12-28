package push_test

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/cookiejar"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/push"
)

func TestPushDevicesAndSettingsAPI(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"push": push.Plugin{}}, map[string]config.Plugin{"push": {Enabled: true}},
		func(s *plugin.Services) { s.DataDir = t.TempDir() })
	if key := apitest.ReadJSON[push.PublicKey](t, apitest.Request(t, f, "GET", "/api/plugins/push/key", "", nil, 200)); key.PublicKey == "" {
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
	apitest.Request(t, f, "POST", "/api/plugins/push/subscriptions", invalid, nil, 400).Body.Close()
	first := apitest.ReadJSON[push.Device](t, apitest.Request(t, f, "POST", "/api/plugins/push/subscriptions", string(body), nil, 201))
	second := apitest.ReadJSON[push.Device](t, apitest.Request(t, f, "POST", "/api/plugins/push/subscriptions", string(body), nil, 201))
	if first != second || first.ID != sub.DeviceID {
		t.Fatalf("subscription should be idempotent: %+v %+v", first, second)
	}
	list := apitest.ReadJSON[struct{ Devices []map[string]any }](t, apitest.Request(t, f, "GET", "/api/plugins/push/subscriptions", "", nil, 200))
	if len(list.Devices) != 1 || len(list.Devices[0]) != 3 || list.Devices[0]["id"] != sub.DeviceID {
		t.Fatalf("unexpected device list: %+v", list)
	}
	// Without Apple's key there is nothing for the native app to turn on.
	native := `{"deviceId":"fixture-native","label":"iPhone","environment":"sandbox","token":"aa01"}`
	apitest.Request(t, f, "POST", "/api/plugins/push/subscriptions/app", native, nil, 409).Body.Close()
	// Another browser signing the rest out ends this one's notifications with its session.
	other := f
	jar, _ := cookiejar.New(nil)
	other.Client = &http.Client{Transport: f.Client.Transport, Jar: jar}
	apitest.Request(t, other, "GET", "/api/me", "", nil, 200).Body.Close()
	apitest.Request(t, other, "DELETE", "/api/sessions", "", nil, 200).Body.Close()
	list = apitest.ReadJSON[struct{ Devices []map[string]any }](t, apitest.Request(t, other, "GET", "/api/plugins/push/subscriptions", "", nil, 200))
	if len(list.Devices) != 0 {
		t.Fatalf("a signed-out device still hears: %+v", list)
	}
	apitest.Request(t, f, "POST", "/api/plugins/push/subscriptions", string(body), nil, 201).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/plugins/push/subscriptions/"+first.ID, "", nil, 204).Body.Close()
	apitest.Request(t, f, "POST", "/api/plugins/push/seen", "", nil, 204).Body.Close()
	const path = "/api/plugins/push/preferences"
	apitest.Request(t, f, "PUT", path, `{"chatReply":false,"jobDone":true,"jobFailed":false,"dreamQuota":true,"dreamPaused":false}`, nil, 200).Body.Close()
	prefs := apitest.ReadJSON[push.Preferences](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if prefs.ChatReply || !prefs.JobDone || prefs.JobFailed || !prefs.DreamQuota || prefs.DreamPaused {
		t.Fatalf("wrong saved preferences: %+v", prefs)
	}
	apitest.Request(t, f, "DELETE", "/api/plugins/push/subscriptions/"+sub.DeviceID, "", nil, 204).Body.Close()
	list = apitest.ReadJSON[struct{ Devices []map[string]any }](t, apitest.Request(t, f, "GET", "/api/plugins/push/subscriptions", "", nil, 200))
	if len(list.Devices) != 0 {
		t.Fatal("unsubscribed device still listed")
	}
}

// With Apple's key the native app registers, and stops hearing once its session ends.
func TestAppRegistersUntilItsSessionEnds(t *testing.T) {
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(private)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("FIXTURE_APNS_KEY", string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})))
	settings := map[string]any{"apns-key-env": "FIXTURE_APNS_KEY", "apns-key-id": "fixture-key"}
	if _, err := (push.Plugin{}).Configure(plugin.Services{}, settings); err == nil {
		t.Fatal("took a key without its team")
	}
	settings["apns-team-id"] = "fixture-team"
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"push": push.Plugin{}},
		map[string]config.Plugin{"push": {Enabled: true, Settings: settings}}, func(s *plugin.Services) { s.DataDir = t.TempDir() })
	type list struct {
		App     bool
		Devices []push.Device
	}
	const path = "/api/plugins/push/subscriptions"
	body := `{"deviceId":"fixture-native","label":"iPhone","environment":"sandbox","token":"aa01"}`
	apitest.Request(t, f, "POST", path+"/app", strings.Replace(body, "sandbox", "elsewhere", 1), nil, 400).Body.Close()
	apitest.Request(t, f, "POST", path+"/app", body, nil, 201).Body.Close()
	if got := apitest.ReadJSON[list](t, apitest.Request(t, f, "GET", path, "", nil, 200)); !got.App || len(got.Devices) != 1 {
		t.Fatalf("the app isn't registered: %+v", got)
	}
	other := f
	jar, _ := cookiejar.New(nil)
	other.Client = &http.Client{Transport: f.Client.Transport, Jar: jar}
	apitest.Request(t, other, "GET", "/api/me", "", nil, 200).Body.Close()
	apitest.Request(t, other, "DELETE", "/api/sessions", "", nil, 200).Body.Close()
	if got := apitest.ReadJSON[list](t, apitest.Request(t, other, "GET", path, "", nil, 200)); len(got.Devices) != 0 {
		t.Fatalf("a signed-out app still hears: %+v", got)
	}
}
