package httpapi_test

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/legacy"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func TestSingleUserSession(t *testing.T) {
	f := studio(t, t.TempDir(), "")
	u, err := url.Parse(f.url)
	if err != nil {
		t.Fatal(err)
	}
	cookies := f.client.Jar.Cookies(u)
	if len(cookies) != 1 || cookies[0].Name != "studio_session" {
		t.Fatalf("expected Studio session cookie, got %d cookies", len(cookies))
	}
	first := readJSON[store.Account](t, request(t, f, "GET", "/api/me", "", nil, 200))
	request(t, f, "POST", "/api/auth/logout", "", map[string]string{"Origin": "https://elsewhere.example"}, 403).Body.Close()
	if len(f.client.Jar.Cookies(u)) != 1 {
		t.Fatal("cross-origin request ended the session")
	}
	request(t, f, "POST", "/api/auth/logout", "", nil, 204).Body.Close()
	if len(f.client.Jar.Cookies(u)) != 0 {
		t.Fatal("logout left a session cookie")
	}
	second := readJSON[store.Account](t, request(t, f, "GET", "/api/me", "", nil, 200))
	if first.ID == 0 || second.ID != first.ID || f.client.Jar.Cookies(u)[0].Value == cookies[0].Value {
		t.Fatal("single-user mode did not create a fresh session for the local account")
	}
}

// oidcStudio serves Studio with sign-in through a fake OpenID Connect issuer. The
// issuer checks the PKCE proof against the authorisation URL stored in redirect.
func oidcStudio(t *testing.T, native ...string) (fixture, *atomic.Pointer[url.URL]) {
	key, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var issuer string
	var redirect atomic.Pointer[url.URL]
	provider := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			fmt.Fprintf(w, `{"issuer":%q,"authorization_endpoint":%q,"token_endpoint":%q,"jwks_uri":%q,"id_token_signing_alg_values_supported":["EdDSA"]}`,
				issuer, issuer+"/authorize", issuer+"/token", issuer+"/keys")
		case "/keys":
			fmt.Fprintf(w, `{"keys":[{"kty":"OKP","crv":"Ed25519","use":"sig","kid":"fixture","x":%q}]}`, base64.RawURLEncoding.EncodeToString(key))
		case "/token":
			start := redirect.Load().Query()
			challenge := sha256.Sum256([]byte(r.FormValue("code_verifier")))
			if r.FormValue("code") != "fixture-code" || start.Get("code_challenge") != base64.RawURLEncoding.EncodeToString(challenge[:]) {
				http.Error(w, "wrong proof", http.StatusBadRequest)
				return
			}
			claims := fmt.Sprintf(`{"iss":%q,"sub":"stable-subject","aud":"studio","exp":%d,"iat":%d,"nonce":%q,"name":"Studio Member"}`,
				issuer, time.Now().Add(time.Hour).Unix(), time.Now().Unix(), start.Get("nonce"))
			encode := base64.RawURLEncoding.EncodeToString
			unsigned := encode([]byte(`{"alg":"EdDSA","kid":"fixture"}`)) + "." + encode([]byte(claims))
			token := unsigned + "." + encode(ed25519.Sign(private, []byte(unsigned)))
			json.NewEncoder(w).Encode(map[string]string{"access_token": "fixture-access", "token_type": "Bearer", "id_token": token})
		default:
			http.NotFound(w, r)
		}
	}))
	issuer = "http://" + provider.Listener.Addr().String()
	provider.Start()
	t.Cleanup(provider.Close)

	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	service, err := auth.New(t.Context(), db, config.Auth{Mode: "oidc", Issuer: issuer, ClientID: "studio", ClientSecret: "fixture", NativeRedirectURIs: native}, "https://studio.example")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(httpapi.API{Auth: service, DB: db, Queue: queue.New(t.Context(), db, nil, nil, nil), Events: events.New(), PublicURL: "https://studio.example",
		Legacy: legacy.NewSyncer(t.TempDir(), t.TempDir(), time.Hour, db, nil, nil)}.Handler())
	t.Cleanup(server.Close)
	client := server.Client()
	client.Jar, err = cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return fixture{url: server.URL, client: client, db: db}, &redirect
}

func TestOIDCCookieSession(t *testing.T) {
	f, redirect := oidcStudio(t)
	db := f.db
	request(t, f, "GET", "/api/me", "", nil, 401).Body.Close()
	// Browser failures return to the app on Studio's own origin, even when the state names elsewhere.
	signInResult := func(state, want string) {
		t.Helper()
		failed := request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+url.QueryEscape(state), "", nil, 303)
		failed.Body.Close()
		if got := failed.Header.Get("Location"); got != "/?sign-in="+want {
			t.Fatalf("sign-in result %q, want %s", got, want)
		}
	}
	signInResult("wrong", "failed")
	signInResult("forged~"+base64.RawURLEncoding.EncodeToString([]byte("https://elsewhere.example")), "failed")
	login := request(t, f, "GET", "/api/auth/login", "", nil, 303)
	login.Body.Close()
	start, err := login.Location()
	if err != nil || start.Query().Get("redirect_uri") != "https://studio.example/api/auth/callback" {
		t.Fatalf("unexpected OIDC redirect: %v", err)
	}
	redirect.Store(start)
	state := url.QueryEscape(start.Query().Get("state"))
	callback := request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+state, "", nil, 303)
	callback.Body.Close()
	var session *http.Cookie
	for _, cookie := range callback.Cookies() {
		if cookie.Name == "studio_session" {
			session = cookie
		}
	}
	if session == nil || !session.HttpOnly || !session.Secure || session.SameSite != http.SameSiteLaxMode {
		t.Fatal("missing protected session cookie")
	}
	member := readJSON[store.Account](t, request(t, f, "GET", "/api/me", "", nil, 200))
	if member.ID == 0 || member.Name != "Studio Member" {
		t.Fatalf("unexpected signed-in user: %+v", member)
	}
	local, err := db.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SetRestrictedModel(t.Context(), local.ID, "blocked", true); err != nil {
		t.Fatal(err)
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"blocked","request":{}}`, nil, 403).Body.Close()
	request(t, f, "GET", "/api/admin", "", nil, 403).Body.Close()
	request(t, f, "GET", "/api/admin/legacy-sync", "", nil, 403).Body.Close()
	request(t, f, "POST", "/api/admin/legacy-sync", "", nil, 403).Body.Close()
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture","request":{"loras":{"adapter":1},"LoRAs":null}}`, nil, 403).Body.Close()
	foreign := map[string]string{"Authorization": "Bearer " + session.Value, "Origin": "https://elsewhere.example"}
	request(t, f, "POST", "/api/auth/logout", "", foreign, 403).Body.Close()
	f.client.Jar = nil
	bearer := map[string]string{"Authorization": "Bearer " + session.Value}
	if readJSON[store.Account](t, request(t, f, "GET", "/api/me", "", bearer, 200)).ID != member.ID {
		t.Fatal("bearer token did not resolve to the signed-in user")
	}
	request(t, f, "POST", "/api/auth/logout", "", foreign, 204).Body.Close()
	request(t, f, "GET", "/api/me", "", bearer, 401).Body.Close()
	request(t, f, "GET", "/api/me", "", map[string]string{"Cookie": session.Name + "=" + session.Value}, 401).Body.Close()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE accounts SET disabled=1 WHERE id=?", member.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.client.Jar, _ = cookiejar.New(nil)
	login = request(t, f, "GET", "/api/auth/login", "", nil, 303)
	login.Body.Close()
	start, _ = login.Location()
	redirect.Store(start)
	signInResult(start.Query().Get("state"), "refused")
}

func TestNativeSignIn(t *testing.T) {
	f, redirect := oidcStudio(t, "studio://auth", "exp://192.168.1.20:8081/--/auth")
	verifier := "fixture-verifier-fixture-verifier-fixture-verifier"
	proof := sha256.Sum256([]byte(verifier))
	native := "/api/auth/login?code_challenge_method=S256&code_challenge=" + base64.RawURLEncoding.EncodeToString(proof[:])
	request(t, f, "GET", native+"&redirect_uri=studio%3A%2F%2Felsewhere", "", nil, 400).Body.Close()
	failed := request(t, f, "GET", native+"&redirect_uri=studio%3A%2F%2Fauth", "", nil, 303)
	failed.Body.Close()
	start, err := failed.Location()
	if err != nil {
		t.Fatal(err)
	}
	failed = request(t, f, "GET", "/api/auth/callback?code=fixture-code&state=forged"+start.Query().Get("state")[43:], "", nil, 303)
	failed.Body.Close()
	if app, err := failed.Location(); err != nil || app.Scheme != "studio" || app.Query().Get("error") != "access_denied" {
		t.Fatalf("a failed native sign-in did not return to the app: %v", err)
	}
	// Without the login cookie, the state alone still returns the failure to the app.
	f.client.Jar, _ = cookiejar.New(nil)
	failed = request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+url.QueryEscape(start.Query().Get("state")), "", nil, 303)
	failed.Body.Close()
	if app, err := failed.Location(); err != nil || app.Scheme != "studio" || app.Query().Get("error") != "access_denied" {
		t.Fatalf("a native sign-in without its cookie did not return to the app: %v", err)
	}
	request(t, f, "GET", native+"&redirect_uri=exp%3A%2F%2F192.168.1.21%3A8081%2F--%2Fauth", "", nil, 400).Body.Close()
	signIn := func(redirectURI string) *url.URL {
		login := request(t, f, "GET", native+"&redirect_uri="+url.QueryEscape(redirectURI), "", nil, 303)
		login.Body.Close()
		start, err := login.Location()
		if err != nil {
			t.Fatal(err)
		}
		redirect.Store(start)
		callback := request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+url.QueryEscape(start.Query().Get("state")), "", nil, 303)
		callback.Body.Close()
		app, err := callback.Location()
		if err != nil || app.String() != redirectURI+"?code="+url.QueryEscape(app.Query().Get("code")) || app.Query().Get("code") == "" {
			t.Fatalf("unexpected native redirect %v: %v", app, err)
		}
		for _, cookie := range callback.Cookies() {
			if cookie.Name == "studio_session" {
				t.Fatal("native sign-in set a session cookie")
			}
		}
		return app
	}
	if signIn("exp://192.168.1.20:8081/--/auth").Host != "192.168.1.20:8081" {
		t.Fatal("an allowed development redirect did not receive the code")
	}
	redeem := func(code, verifier string, status int) *http.Response {
		body, _ := json.Marshal(map[string]string{"code": code, "codeVerifier": verifier})
		return request(t, f, "POST", "/api/auth/token", string(body), nil, status)
	}

	redeem(signIn("studio://auth").Query().Get("code"), verifier+"-wrong", 400).Body.Close()
	code := signIn("studio://auth").Query().Get("code")
	token := readJSON[struct{ Token string }](t, redeem(code, verifier, 200)).Token
	redeem(code, verifier, 400).Body.Close()

	bearer := map[string]string{"Authorization": "Bearer " + token}
	if readJSON[store.Account](t, request(t, f, "GET", "/api/me", "", bearer, 200)).Name != "Studio Member" {
		t.Fatal("bearer token did not resolve to the signed-in user")
	}
	stream := request(t, f, "GET", "/api/events", "", bearer, 200)
	stream.Body.Close()
	other := readJSON[struct{ Token string }](t, redeem(signIn("studio://auth").Query().Get("code"), verifier, 200)).Token
	both := map[string]string{"Authorization": "Bearer " + token, "Cookie": "studio_session=" + other}
	request(t, f, "POST", "/api/auth/logout", "", both, 204).Body.Close()
	request(t, f, "GET", "/api/me", "", bearer, 401).Body.Close()
	request(t, f, "GET", "/api/me", "", map[string]string{"Authorization": "Bearer " + other}, 401).Body.Close()
}

func TestSingleUserNativeSignIn(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	service, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user", NativeRedirectURIs: []string{"studio://auth"}}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(httpapi.API{Auth: service, DB: db, Queue: queue.New(t.Context(), db, nil, nil, nil), Events: events.New(), PublicURL: "http://localhost"}.Handler())
	t.Cleanup(server.Close)
	client := server.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	f := fixture{url: server.URL, client: client}
	proof := sha256.Sum256([]byte("fixture-verifier"))
	login := request(t, f, "GET", "/api/auth/login?code_challenge_method=S256&redirect_uri=studio%3A%2F%2Fauth&code_challenge="+
		base64.RawURLEncoding.EncodeToString(proof[:]), "", nil, 303)
	login.Body.Close()
	if app, err := login.Location(); err != nil || app.Scheme != "studio" || app.Query().Get("code") == "" || len(login.Cookies()) != 0 {
		t.Fatalf("single-user native login did not return a code without a cookie: %v", err)
	}
	stale := request(t, f, "GET", "/api/me", "", map[string]string{"Authorization": "Bearer revoked"}, 401)
	stale.Body.Close()
	if len(stale.Cookies()) != 0 {
		t.Fatal("a bearer request was given a single-user cookie")
	}
}

func TestAppShellFallback(t *testing.T) {
	f := studio(t, t.TempDir(), "")
	res := request(t, f, "GET", "/gallery/42", "", nil, 200)
	res.Body.Close()
	if res.Header.Get("Cache-Control") != "no-cache" || res.Header.Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatal(res.Header)
	}
	request(t, f, "GET", "/missing.js", "", nil, 404).Body.Close()
	request(t, f, "GET", "/api/unknown", "", nil, 404).Body.Close()
}
