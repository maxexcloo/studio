package httpapi_test

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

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
		return fixture{url: server.URL, client: newClient(server), db: db}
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
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"ada","password":"`+strings.Repeat("a", 73)+`"}`, nil, 400).Body.Close()
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"Ada Lovelace","password":"correct horse"}`, nil, 400).Body.Close()
	request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"Ada","password":"correct horse"}`, map[string]string{"Origin": "http://127.0.0.1"}, 204).Body.Close()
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
	other := browser()
	request(t, other, "POST", "/api/sign-in", `{"username":"bea","password":"bea's first one"}`, nil, 204).Body.Close()
	request(t, bea, "PUT", "/api/me/password", `{"current":"wrong horse","password":"bea's second one"}`, nil, 401).Body.Close()
	request(t, bea, "PUT", "/api/me/password", `{"current":"bea's first one","password":"bea's second one"}`, nil, 204).Body.Close()
	request(t, bea, "GET", "/api/me", "", nil, 200).Body.Close()
	request(t, other, "GET", "/api/me", "", nil, 401).Body.Close()
	again := browser()
	request(t, again, "POST", "/api/sign-in", `{"username":"bea","password":"bea's first one"}`, nil, 401).Body.Close()
	request(t, again, "POST", "/api/sign-in", `{"username":"bea","password":"bea's second one"}`, nil, 204).Body.Close()
	// Bea renames the username she signs in with, behind her password.
	request(t, bea, "PUT", "/api/me/username", `{"current":"wrong horse","username":"beatrice"}`, nil, 401).Body.Close()
	request(t, bea, "PUT", "/api/me/username", `{"current":"bea's second one","username":"ada"}`, nil, 409).Body.Close()
	request(t, bea, "PUT", "/api/me/username", `{"current":"bea's second one","username":"Beatrice"}`, nil, 204).Body.Close()
	me := readJSON[store.Account](t, request(t, bea, "GET", "/api/me", "", nil, 200))
	if me.Name != "beatrice" {
		t.Errorf("renamed to %+v", me)
	}
	request(t, browser(), "POST", "/api/sign-in", `{"username":"bea","password":"bea's second one"}`, nil, 401).Body.Close()
	request(t, browser(), "POST", "/api/sign-in", `{"username":"beatrice","password":"bea's second one"}`, nil, 204).Body.Close()
	// An administrator's rename moves the username she signs in with too.
	request(t, admin, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", me.ID), `{"name":"Trix"}`, nil, 200).Body.Close()
	request(t, browser(), "POST", "/api/sign-in", `{"username":"beatrice","password":"bea's second one"}`, nil, 401).Body.Close()
	request(t, browser(), "POST", "/api/sign-in", `{"username":"trix","password":"bea's second one"}`, nil, 204).Body.Close()
}

// TestSessionsEndAWeekUnused checks that using a session pushes its end a week out, and that one
// left past its end no longer signs in.
func TestSessionsEndAWeekUnused(t *testing.T) {
	t.Parallel()
	db := openStore(t)
	f := signInStudio(t, db, config.Auth{Mode: "local"})()
	request(t, f, "POST", "/api/sign-in/set-up", `{"username":"Ada","password":"correct horse"}`, nil, 204).Body.Close()
	exec := func(query string, args ...any) {
		t.Helper()
		if err := db.Write(t.Context(), func(tx *sql.Tx) error { _, err := tx.ExecContext(t.Context(), query, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE sessions SET expires_at = unixepoch() + 60")
	request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	var left int64
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT expires_at - unixepoch() FROM sessions").Scan(&left)
	}); err != nil || left < 6*24*3600 {
		t.Fatalf("a used session ends in %ds (%v), want about a week", left, err)
	}
	exec("UPDATE sessions SET expires_at = unixepoch() - 1")
	request(t, f, "GET", "/api/me", "", nil, 401).Body.Close()
}
