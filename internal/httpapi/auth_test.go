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
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestSingleUserSession(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	u, err := url.Parse(f.URL)
	if err != nil {
		t.Fatal(err)
	}
	cookies := f.Client.Jar.Cookies(u)
	if len(cookies) != 1 || cookies[0].Name != "studio_session" {
		t.Fatalf("expected Studio session cookie, got %d cookies", len(cookies))
	}
	first := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	apitest.Request(t, f, "POST", "/api/auth/logout", "", map[string]string{"Origin": "https://elsewhere.example"}, 403).Body.Close()
	if len(f.Client.Jar.Cookies(u)) != 1 {
		t.Fatal("cross-origin request ended the session")
	}
	apitest.Request(t, f, "POST", "/api/auth/logout", "", nil, 204).Body.Close()
	if len(f.Client.Jar.Cookies(u)) != 0 {
		t.Fatal("logout left a session cookie")
	}
	second := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	if first.ID == 0 || second.ID != first.ID || f.Client.Jar.Cookies(u)[0].Value == cookies[0].Value {
		t.Fatal("single-user mode did not create a fresh session for the local account")
	}
	// Single-user Studio answers only this computer: not through a proxy, and not at another site's
	// name rebound to this machine. Health checks still answer.
	apitest.Request(t, f, "GET", "/api/me", "", map[string]string{"X-Forwarded-For": "192.0.2.7"}, 403).Body.Close()
	rebound, err := http.NewRequest("GET", f.URL+"/api/me", nil)
	if err != nil {
		t.Fatal(err)
	}
	rebound.Host = "attacker.example"
	for path, want := range map[string]int{"/api/me": 403, "/api/ping": 200} {
		rebound.URL.Path = path
		res, err := f.Client.Do(rebound)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("%s at another host returned %d", path, res.StatusCode)
		}
	}
}

func TestReadyNeedsAWritableDataFolder(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root writes to a read-only folder")
	}
	dir := t.TempDir()
	f := apitest.Studio(t, dir, "")
	apitest.Request(t, f, "GET", "/api/ready", "", nil, 200).Body.Close()
	storage := filepath.Join(dir, "studio")
	if err := os.Chmod(storage, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(storage, 0o700) })
	apitest.Request(t, f, "GET", "/api/ready", "", nil, 503).Body.Close()
}

type oidcUser struct {
	sub    string
	name   string
	groups []string
}

// oidcStudio serves Studio with sign-in through a fake OpenID Connect issuer. The
// issuer checks the PKCE proof against the authorisation URL stored in redirect.
func oidcStudio(t *testing.T, authCfg config.Auth) (apitest.Fixture, *atomic.Pointer[url.URL], *atomic.Pointer[oidcUser]) {
	key, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var issuer string
	var redirect atomic.Pointer[url.URL]
	var user atomic.Pointer[oidcUser]
	user.Store(&oidcUser{sub: "stable-subject", name: "Studio Member"})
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
			u := user.Load()
			payload := map[string]any{
				"iss":   issuer,
				"sub":   u.sub,
				"aud":   "studio",
				"exp":   time.Now().Add(time.Hour).Unix(),
				"iat":   time.Now().Unix(),
				"nonce": start.Get("nonce"),
				"name":  u.name,
			}
			if u.groups != nil {
				payload["groups"] = u.groups
			}
			claims, err := json.Marshal(payload)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			encode := base64.RawURLEncoding.EncodeToString
			unsigned := encode([]byte(`{"alg":"EdDSA","kid":"fixture"}`)) + "." + encode(claims)
			token := unsigned + "." + encode(ed25519.Sign(private, []byte(unsigned)))
			json.NewEncoder(w).Encode(map[string]string{"access_token": "fixture-access", "token_type": "Bearer", "id_token": token})
		default:
			http.NotFound(w, r)
		}
	}))
	issuer = "http://" + provider.Listener.Addr().String()
	provider.Start()
	t.Cleanup(provider.Close)

	db, err := apitest.OpenDB(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	authCfg.Mode = "oidc"
	authCfg.Issuer = issuer
	authCfg.ClientID = "studio"
	authCfg.ClientSecret = "fixture"
	service, err := auth.New(t.Context(), db, authCfg, "https://studio.example")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(httpapi.API{Auth: service, DB: db, Queue: queue.New(t.Context(), db, nil, nil, nil), Events: events.New(), PublicURL: "https://studio.example"}.Handler())
	t.Cleanup(server.Close)
	client := server.Client()
	client.Jar, err = cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return apitest.Fixture{URL: server.URL, Client: client, DB: db}, &redirect, &user
}

func TestOIDCCookieSession(t *testing.T) {
	t.Parallel()
	f, redirect, _ := oidcStudio(t, config.Auth{})
	db := f.DB
	apitest.Request(t, f, "GET", "/api/me", "", nil, 401).Body.Close()
	// A share into the signed-out installed app lands on the gallery's sign-in.
	shared := apitest.Request(t, f, "POST", "/share", "", nil, http.StatusSeeOther)
	shared.Body.Close()
	if shared.Header.Get("Location") != "/images" {
		t.Fatalf("signed-out share went to %q", shared.Header.Get("Location"))
	}
	// Browser failures return to the app on Studio's own origin, even when the state names elsewhere.
	signInResult := func(state, want string) {
		t.Helper()
		failed := apitest.Request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+url.QueryEscape(state), "", nil, 303)
		failed.Body.Close()
		if got := failed.Header.Get("Location"); got != "/?sign-in="+want {
			t.Fatalf("sign-in result %q, want %s", got, want)
		}
	}
	signInResult("wrong", "failed")
	signInResult("forged~"+base64.RawURLEncoding.EncodeToString([]byte("https://elsewhere.example")), "failed")
	login := apitest.Request(t, f, "GET", "/api/auth/login", "", nil, 303)
	login.Body.Close()
	start, err := login.Location()
	if err != nil || start.Query().Get("redirect_uri") != "https://studio.example/api/auth/callback" {
		t.Fatalf("unexpected OIDC redirect: %v", err)
	}
	if slices.Contains(strings.Fields(start.Query().Get("scope")), "groups") {
		t.Fatalf("unexpected groups scope without admin-group: %q", start.Query().Get("scope"))
	}
	redirect.Store(start)
	state := url.QueryEscape(start.Query().Get("state"))
	callback := apitest.Request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+state, "", nil, 303)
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
	member := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	if member.ID == 0 || member.Name != "Studio Member" || member.GroupName == nil || *member.GroupName != "User" {
		t.Fatalf("unexpected signed-in user: %+v", member)
	}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO restricted_models VALUES ('blocked')")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"blocked","request":{}}`, nil, 403).Body.Close()
	apitest.Request(t, f, "GET", "/api/admin", "", nil, 403).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture","request":{"loras":[{"name":"adapter","strength":1}]}}`, nil, 403).Body.Close()
	apitest.Request(t, f, "POST", "/api/auth/logout", "", map[string]string{"Origin": "https://elsewhere.example"}, 403).Body.Close()
	f.Client.Jar = nil
	// A session is a cookie; its value sent as a bearer token signs no one in.
	apitest.Request(t, f, "GET", "/api/me", "", map[string]string{"Authorization": "Bearer " + session.Value}, 401).Body.Close()
	cookie := map[string]string{"Cookie": session.Name + "=" + session.Value}
	if apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", cookie, 200)).ID != member.ID {
		t.Fatal("the session cookie did not resolve to the signed-in user")
	}
	apitest.Request(t, f, "POST", "/api/auth/logout", "", cookie, 204).Body.Close()
	apitest.Request(t, f, "GET", "/api/me", "", cookie, 401).Body.Close()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE accounts SET disabled=1 WHERE id=?", member.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.Client.Jar, _ = cookiejar.New(nil)
	login = apitest.Request(t, f, "GET", "/api/auth/login", "", nil, 303)
	login.Body.Close()
	start, _ = login.Location()
	redirect.Store(start)
	signInResult(start.Query().Get("state"), "refused")
}

func TestOIDCAdminGroup(t *testing.T) {
	t.Parallel()
	f, redirect, user := oidcStudio(t, config.Auth{AdminGroup: "administrators"})
	signIn := func(u oidcUser) accounts.Account {
		t.Helper()
		f.Client.Jar, _ = cookiejar.New(nil)
		user.Store(&u)
		login := apitest.Request(t, f, "GET", "/api/auth/login", "", nil, 303)
		login.Body.Close()
		start, err := login.Location()
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Contains(strings.Fields(start.Query().Get("scope")), "groups") {
			t.Fatalf("missing groups scope in %q", start.Query().Get("scope"))
		}
		redirect.Store(start)
		cb := apitest.Request(t, f, "GET", "/api/auth/callback?code=fixture-code&state="+url.QueryEscape(start.Query().Get("state")), "", nil, 303)
		cb.Body.Close()
		if got := cb.Header.Get("Location"); got != "/" {
			t.Fatalf("sign-in went to %q, want /", got)
		}
		return apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	}

	// A member outside the admin group stays an ordinary user.
	member := signIn(oidcUser{sub: "member", name: "Member", groups: []string{"users"}})
	if member.Role != accounts.User {
		t.Fatalf("non-admin group member role = %q, want %q", member.Role, accounts.User)
	}
	apitest.Request(t, f, "GET", "/api/admin", "", nil, 403).Body.Close()

	// A member of the admin group becomes administrator while there is none.
	admin := signIn(oidcUser{sub: "admin", name: "Admin", groups: []string{"users", "administrators"}})
	if admin.Role != accounts.Administrator {
		t.Fatalf("admin group member role = %q, want %q", admin.Role, accounts.Administrator)
	}
	apitest.Request(t, f, "GET", "/api/admin", "", nil, 200).Body.Close()

	// Once an administrator exists, another member of the group signs in as a regular user.
	second := signIn(oidcUser{sub: "second-admin", name: "Second Admin", groups: []string{"administrators"}})
	if second.Role != accounts.User {
		t.Fatalf("second admin group member role = %q, want %q", second.Role, accounts.User)
	}
	apitest.Request(t, f, "GET", "/api/admin", "", nil, 403).Body.Close()
}

func TestUnknownPathsNotFound(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	apitest.Request(t, f, "GET", "/missing.js", "", nil, 404).Body.Close()
	apitest.Request(t, f, "GET", "/api/unknown", "", nil, 404).Body.Close()
	// Studio hands no session out as a token.
	apitest.Request(t, f, "POST", "/api/auth/token", "{}", nil, 404).Body.Close()
}

func TestOIDCTakesAnAdministratorsPasswordOnlyWhenSet(t *testing.T) {
	t.Parallel()
	for _, on := range []bool{false, true} {
		f, _, _ := oidcStudio(t, config.Auth{PasswordSignIn: on})
		if _, err := auth.CreateAdmin(t.Context(), f.DB, "ada", "correct horse"); err != nil {
			t.Fatal(err)
		}
		apitest.Request(t, f, "POST", "/api/sign-in/set-up", `{"username":"eve","password":"correct horse"}`, nil, 409).Body.Close()
		status := map[bool]int{false: 401, true: 204}[on]
		apitest.Request(t, f, "POST", "/api/sign-in", `{"username":"ada","password":"correct horse"}`, nil, status).Body.Close()
		// A user's password stays refused beside single sign-on.
		hash, _ := auth.Hash("correct horse")
		if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.Exec("INSERT INTO accounts(subject,name,role,password_hash) VALUES ('user bob','bob','user',?)", hash)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		apitest.Request(t, f, "POST", "/api/sign-in", `{"username":"bob","password":"correct horse"}`, nil, 401).Body.Close()
	}
}

// Beside single sign-on, an administrator's Rename moves a password account's username with its name.
func TestAdminRenameMovesAPasswordAccountsUsernameBesideOIDC(t *testing.T) {
	t.Parallel()
	f, _, _ := oidcStudio(t, config.Auth{PasswordSignIn: true})
	if _, err := auth.CreateAdmin(t.Context(), f.DB, "ada", "correct horse"); err != nil {
		t.Fatal(err)
	}
	hash, _ := auth.Hash("correct horse")
	var bob int64
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("INSERT INTO accounts(subject,name,role,password_hash) VALUES ('user bob','bob','administrator',?) RETURNING id", hash).Scan(&bob)
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "POST", "/api/sign-in", `{"username":"ada","password":"correct horse"}`, nil, 204).Body.Close()
	apitest.Request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", bob), `{"name":"robert"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/sign-in", `{"username":"robert","password":"correct horse"}`, nil, 204).Body.Close()
}

func TestSameOriginEnforcesEnvConfiguredPublicURL(t *testing.T) {
	t.Setenv("STUDIO_SERVER_PUBLIC_URL", "https://studio.example.org")
	dir := t.TempDir()
	db, err := apitest.OpenDB(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "local"}, "https://studio.example.org")
	if err != nil {
		t.Fatal(err)
	}
	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	list := config.Settings(nil)
	settings := &httpapi.Settings{File: file, List: list, Running: file.Values(list, nil)}
	handler := (httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, PublicURL: "https://studio.example.org"}).Handler()

	// HTTP downgrade on the same Host must be rejected when public-url is set via env var.
	req := httptest.NewRequest("POST", "http://studio.example.org/api/auth/logout", nil)
	req.Host = "studio.example.org"
	req.Header.Set("Origin", "http://studio.example.org")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("http origin downgrade answered %d, want 403", rec.Code)
	}

	// Matching configured public-url origin is allowed.
	req = httptest.NewRequest("POST", "https://studio.example.org/api/auth/logout", nil)
	req.Host = "studio.example.org"
	req.Header.Set("Origin", "https://studio.example.org")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("matching origin answered %d, want 204", rec.Code)
	}
}
