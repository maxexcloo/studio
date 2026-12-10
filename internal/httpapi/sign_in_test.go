package httpapi_test

import (
	"context"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/store"
)

type signInState struct {
	Mode  string
	SetUp bool
}

// signInStudio serves Studio in a sign-in mode on db, with a fresh browser each call to browser.
func signInStudio(t *testing.T, db *store.Store, cfg config.Auth) (browser func() fixture) {
	t.Helper()
	accounts, err := auth.New(t.Context(), db, cfg, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), PublicURL: "http://localhost"}.Handler())
	t.Cleanup(server.Close)
	return func() fixture {
		jar, _ := cookiejar.New(nil)
		return fixture{url: server.URL, client: &http.Client{Jar: jar, Timeout: 10 * time.Second}, db: db}
	}
}

func openStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := openDB(context.Background(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

func TestSingleUserSignsInOnSight(t *testing.T) {
	f := signInStudio(t, openStore(t), config.Auth{Mode: "single-user"})()
	if got := readJSON[signInState](t, request(t, f, "GET", "/api/sign-in", "", nil, 200)); got.Mode != "single-user" {
		t.Errorf("sign-in %+v", got)
	}
	request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	request(t, f, "POST", "/api/sign-in", `{"password":"anything at all"}`, nil, 401).Body.Close()
}

func TestLocalSignInSetsUpItsAdministratorThenAccounts(t *testing.T) {
	t.Parallel()
	db := openStore(t)
	browser := signInStudio(t, db, config.Auth{Mode: "local"})
	admin := browser()
	request(t, admin, "GET", "/api/me", "", nil, 401).Body.Close()
	if got := readJSON[signInState](t, request(t, admin, "GET", "/api/sign-in", "", nil, 200)); got.Mode != "local" || !got.SetUp {
		t.Errorf("before set-up %+v", got)
	}
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"ada","password":"short"}`, nil, 400).Body.Close()
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"Ada Lovelace","password":"correct horse"}`, nil, 400).Body.Close()
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"Ada","password":"correct horse"}`, nil, 204).Body.Close()
	if me := readJSON[store.Account](t, request(t, admin, "GET", "/api/me", "", nil, 200)); me.Role != store.Administrator {
		t.Errorf("set-up made %+v", me)
	}
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"eve","password":"correct horse"}`, nil, 409).Body.Close()
	deployment := readJSON[struct {
		SingleUser bool
		SignIn     string
	}](t, request(t, admin, "GET", "/api/settings/deployment", "", nil, 200))
	if deployment.SingleUser || deployment.SignIn != "local" {
		t.Errorf("deployment %+v", deployment)
	}

	// The administrator adds an account, which signs in with its own password and changes it.
	request(t, admin, "POST", "/api/admin/accounts", `{"name":"Bea","subject":"bea","role":"user","groupId":"user"}`, nil, 400).Body.Close()
	request(t, admin, "POST", "/api/admin/accounts", `{"name":"Bea","subject":"bea","role":"user","groupId":"user","password":"bea's first one"}`, nil, 201).Body.Close()
	bea := browser()
	request(t, bea, "POST", "/api/sign-in", `{"username":"bea","password":"wrong horse"}`, nil, 401).Body.Close()
	request(t, bea, "POST", "/api/sign-in", `{"username":"nobody","password":"bea's first one"}`, nil, 401).Body.Close()
	request(t, bea, "POST", "/api/sign-in", `{"username":"BEA","password":"bea's first one"}`, map[string]string{"Origin": "http://elsewhere"}, 403).Body.Close()
	request(t, bea, "POST", "/api/sign-in", `{"username":"BEA","password":"bea's first one"}`, nil, 204).Body.Close()
	if me := readJSON[store.Account](t, request(t, bea, "GET", "/api/me", "", nil, 200)); me.Name != "Bea" || me.Role != store.User {
		t.Errorf("signed in as %+v", me)
	}
	request(t, bea, "PUT", "/api/me/password", `{"current":"wrong horse","password":"bea's second one"}`, nil, 401).Body.Close()
	request(t, bea, "PUT", "/api/me/password", `{"current":"bea's first one","password":"bea's second one"}`, nil, 204).Body.Close()
	again := browser()
	request(t, again, "POST", "/api/sign-in", `{"username":"bea","password":"bea's first one"}`, nil, 401).Body.Close()
	request(t, again, "POST", "/api/sign-in", `{"username":"bea","password":"bea's second one"}`, nil, 204).Body.Close()
}
