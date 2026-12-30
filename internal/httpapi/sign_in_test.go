package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type signInState struct {
	Mode  string
	SetUp bool
}

// signInStudio serves Studio in a sign-in mode on db, with a fresh browser each call to browser.
func signInStudio(t *testing.T, db *store.Store, cfg config.Auth) (browser func() apitest.Fixture) {
	t.Helper()
	accounts, err := auth.New(t.Context(), db, cfg, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), PublicURL: "http://localhost"}.Handler())
	t.Cleanup(server.Close)
	return func() apitest.Fixture {
		return apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}
	}
}

func openStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := apitest.OpenDB(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

func TestSingleUserSignsInOnSight(t *testing.T) {
	f := signInStudio(t, openStore(t), config.Auth{Mode: "single-user"})()
	if got := apitest.ReadJSON[signInState](t, apitest.Request(t, f, "GET", "/api/sign-in", "", nil, 200)); got.Mode != "single-user" {
		t.Errorf("sign-in %+v", got)
	}
	apitest.Request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/sign-in", `{"password":"anything at all"}`, nil, 401).Body.Close()
}

func TestLocalSignInSetsUpItsAdministratorThenAccounts(t *testing.T) {
	t.Parallel()
	db := openStore(t)
	browser := signInStudio(t, db, config.Auth{Mode: "local"})
	admin := browser()
	apitest.Request(t, admin, "GET", "/api/me", "", nil, 401).Body.Close()
	if got := apitest.ReadJSON[signInState](t, apitest.Request(t, admin, "GET", "/api/sign-in", "", nil, 200)); got.Mode != "local" || !got.SetUp {
		t.Errorf("before set-up %+v", got)
	}
	apitest.Request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"ada","password":"short"}`, nil, 400).Body.Close()
	apitest.Request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"ada","password":"`+strings.Repeat("a", 73)+`"}`, nil, 400).Body.Close()
	apitest.Request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"Ada Lovelace","password":"correct horse"}`, nil, 400).Body.Close()
	apitest.Request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"Ada","password":"correct horse"}`, map[string]string{"Origin": "http://127.0.0.1"}, 204).Body.Close()
	if me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, admin, "GET", "/api/me", "", nil, 200)); me.Role != accounts.Administrator {
		t.Errorf("set-up made %+v", me)
	}
	apitest.Request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"eve","password":"correct horse"}`, nil, 409).Body.Close()
	deployment := apitest.ReadJSON[struct {
		SingleUser bool
		SignIn     string
	}](t, apitest.Request(t, admin, "GET", "/api/settings/deployment", "", nil, 200))
	if deployment.SingleUser || deployment.SignIn != "local" {
		t.Errorf("deployment %+v", deployment)
	}

	// The administrator adds an account, which signs in with its own password and changes it.
	apitest.Request(t, admin, "POST", "/api/admin/accounts", `{"name":"Bea","subject":"bea","role":"user","groupId":"user"}`, nil, 400).Body.Close()
	apitest.Request(t, admin, "POST", "/api/admin/accounts", `{"name":"Bea","subject":"bea","role":"user","groupId":"user","password":"bea's first one"}`, nil, 201).Body.Close()
	bea := browser()
	apitest.Request(t, bea, "POST", "/api/sign-in", `{"username":"bea","password":"wrong horse"}`, nil, 401).Body.Close()
	apitest.Request(t, bea, "POST", "/api/sign-in", `{"username":"nobody","password":"bea's first one"}`, nil, 401).Body.Close()
	apitest.Request(t, bea, "POST", "/api/sign-in", `{"username":"BEA","password":"bea's first one"}`, map[string]string{"Origin": "http://elsewhere"}, 403).Body.Close()
	apitest.Request(t, bea, "POST", "/api/sign-in", `{"username":"BEA","password":"bea's first one"}`, nil, 204).Body.Close()
	if me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, bea, "GET", "/api/me", "", nil, 200)); me.Name != "Bea" || me.Role != accounts.User {
		t.Errorf("signed in as %+v", me)
	}
	beaDeployment := apitest.ReadJSON[struct {
		SingleUser  bool
		SignIn      string
		Agent       bool
		RadianceURL string
	}](t, apitest.Request(t, bea, "GET", "/api/settings/deployment", "", nil, 200))
	if beaDeployment.SingleUser || beaDeployment.SignIn != "local" || beaDeployment.Agent || beaDeployment.RadianceURL != "" {
		t.Errorf("non-admin deployment %+v", beaDeployment)
	}
	other := browser()
	apitest.Request(t, other, "POST", "/api/sign-in", `{"username":"bea","password":"bea's first one"}`, nil, 204).Body.Close()
	apitest.Request(t, bea, "PUT", "/api/me/password", `{"current":"wrong horse","password":"bea's second one"}`, nil, 401).Body.Close()
	apitest.Request(t, bea, "PUT", "/api/me/password", `{"current":"bea's first one","password":"bea's second one"}`, nil, 204).Body.Close()
	apitest.Request(t, bea, "GET", "/api/me", "", nil, 200).Body.Close()
	apitest.Request(t, other, "GET", "/api/me", "", nil, 401).Body.Close()
	again := browser()
	apitest.Request(t, again, "POST", "/api/sign-in", `{"username":"bea","password":"bea's first one"}`, nil, 401).Body.Close()
	apitest.Request(t, again, "POST", "/api/sign-in", `{"username":"bea","password":"bea's second one"}`, nil, 204).Body.Close()
	// Bea renames the username she signs in with, behind her password.
	apitest.Request(t, bea, "PUT", "/api/me/username", `{"current":"wrong horse","username":"beatrice"}`, nil, 401).Body.Close()
	apitest.Request(t, bea, "PUT", "/api/me/username", `{"current":"bea's second one","username":"ada"}`, nil, 409).Body.Close()
	apitest.Request(t, bea, "PUT", "/api/me/username", `{"current":"bea's second one","username":"Beatrice"}`, nil, 204).Body.Close()
	me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, bea, "GET", "/api/me", "", nil, 200))
	if me.Name != "beatrice" {
		t.Errorf("renamed to %+v", me)
	}
	// The name she is shown by stays the one she signs in with.
	apitest.Request(t, bea, "PATCH", "/api/me", `{"name":"Someone Else"}`, nil, 409).Body.Close()
	apitest.Request(t, browser(), "POST", "/api/sign-in", `{"username":"bea","password":"bea's second one"}`, nil, 401).Body.Close()
	apitest.Request(t, browser(), "POST", "/api/sign-in", `{"username":"beatrice","password":"bea's second one"}`, nil, 204).Body.Close()
	// An administrator's rename moves the username she signs in with too.
	apitest.Request(t, admin, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", me.ID), `{"name":"Trix"}`, nil, 200).Body.Close()
	apitest.Request(t, browser(), "POST", "/api/sign-in", `{"username":"beatrice","password":"bea's second one"}`, nil, 401).Body.Close()
	apitest.Request(t, browser(), "POST", "/api/sign-in", `{"username":"trix","password":"bea's second one"}`, nil, 204).Body.Close()
}

// TestSessionsLastUntilSignOut checks that a session unused for a year still signs in, noting the
// use, and that signing out ends it.
func TestRepeatedWrongPasswordsHoldTheUsername(t *testing.T) {
	t.Parallel()
	browser := signInStudio(t, openStore(t), config.Auth{Mode: "local"})
	apitest.Request(t, browser(), "POST", "/api/sign-in/set-up", `{"username":"ada","password":"correct horse"}`, nil, 204).Body.Close()
	guesser := browser()
	for range 5 {
		apitest.Request(t, guesser, "POST", "/api/sign-in", `{"username":"ada","password":"wrong horse"}`, nil, 401).Body.Close()
	}
	apitest.Request(t, browser(), "POST", "/api/sign-in", `{"username":"Ada","password":"correct horse"}`, nil, 429).Body.Close()
	apitest.Request(t, browser(), "POST", "/api/sign-in", `{"username":"bea","password":"wrong horse"}`, nil, 401).Body.Close()
}

func TestSessionsLastUntilSignOut(t *testing.T) {
	t.Parallel()
	db := openStore(t)
	f := signInStudio(t, db, config.Auth{Mode: "local"})()
	apitest.Request(t, f, "POST", "/api/sign-in/set-up", `{"username":"Ada","password":"correct horse"}`, nil, 204).Body.Close()
	var idle int64
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE sessions SET used_at = unixepoch() - 365*86400")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT unixepoch() - used_at FROM sessions").Scan(&idle)
	}); err != nil || idle > 60 {
		t.Fatalf("a used session was last used %ds ago (%v), want now", idle, err)
	}
	apitest.Request(t, f, "POST", "/api/auth/logout", "", nil, 204).Body.Close()
	apitest.Request(t, f, "GET", "/api/me", "", nil, 401).Body.Close()
}

func TestStudioStartsWhileSingleSignOnIsDownAndSignsInOnceItAnswers(t *testing.T) {
	t.Parallel()
	var up atomic.Bool
	var identity *httptest.Server
	identity = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up.Load() {
			http.Error(w, "no available server", http.StatusServiceUnavailable)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"issuer": identity.URL, "authorization_endpoint": identity.URL + "/auth",
			"token_endpoint": identity.URL + "/token", "jwks_uri": identity.URL + "/keys"})
	}))
	t.Cleanup(identity.Close)
	f := signInStudio(t, openStore(t), config.Auth{Mode: "oidc", Issuer: identity.URL, ClientID: "studio"})()
	client := *f.Client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	login := func() string {
		response, err := client.Get(f.URL + "/api/auth/login")
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		return response.Header.Get("Location")
	}
	if got := login(); got != "/?sign-in=unavailable" {
		t.Errorf("while down, sign-in goes to %q", got)
	}
	up.Store(true)
	if got := login(); !strings.HasPrefix(got, identity.URL+"/auth?") {
		t.Errorf("once up, sign-in goes to %q", got)
	}
}

// A browser back from a proxy's own login goes to the page it left, and never to another site.
func TestReturnGoesOnlyToThisStudio(t *testing.T) {
	f := signInStudio(t, openStore(t), config.Auth{Mode: "local"})()
	f.Client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	for to, want := range map[string]string{
		"/chat/abc?sort=new":    "/chat/abc?sort=new",
		"":                      "/",
		"images":                "/",
		"https://other.example": "/",
		"//other.example/a":     "/",
		`/\\other.example`:      "/",
		"/\t/other.example":     "/",
		"javascript:alert(1)":   "/",
	} {
		res := apitest.Request(t, f, "GET", "/api/auth/return?to="+url.QueryEscape(to), "", nil, http.StatusSeeOther)
		res.Body.Close()
		if got := res.Header.Get("Location"); got != want {
			t.Errorf("%q goes to %q, want %q", to, got, want)
		}
	}
}
