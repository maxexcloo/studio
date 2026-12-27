package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"

	"golang.org/x/oauth2"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store"
)

func appToken(t *testing.T, f apitest.Fixture, in auth.TokenRequest, status int) map[string]string {
	t.Helper()
	body, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	res := apitest.Request(t, f, "POST", "/api/auth/token", string(body), nil, status)
	if len(res.Cookies()) != 0 {
		t.Fatal("the app was given a cookie")
	}
	if status != 200 {
		res.Body.Close()
		return nil
	}
	return map[string]string{"Authorization": "Bearer " + apitest.ReadJSON[struct{ Token string }](t, res).Token}
}

func TestAppSignsInWithSingleSignOn(t *testing.T) {
	t.Parallel()
	f, redirect, _ := oidcStudio(t, config.Auth{})
	verifier := oauth2.GenerateVerifier()
	login := "/api/auth/login?code_challenge_method=S256&code_challenge=" + oauth2.S256ChallengeFromVerifier(verifier)
	apitest.Request(t, f, "GET", "/api/auth/login?code_challenge_method=S256&code_challenge=short", "", nil, 400).Body.Close()
	apitest.Request(t, f, "GET", "/api/auth/login?code_challenge="+oauth2.S256ChallengeFromVerifier(verifier), "", nil, 400).Body.Close()

	location := func(path string) *url.URL {
		t.Helper()
		res := apitest.Request(t, f, "GET", path, "", nil, 303)
		res.Body.Close()
		for _, cookie := range res.Cookies() {
			if cookie.Name == "studio_session" {
				t.Fatal("the app's sign-in set a session cookie")
			}
		}
		to, err := res.Location()
		if err != nil {
			t.Fatal(err)
		}
		return to
	}
	signIn := func() string {
		t.Helper()
		start := location(login)
		redirect.Store(start)
		back := location("/api/auth/callback?code=fixture-code&state=" + url.QueryEscape(start.Query().Get("state")))
		if back.Scheme != "com.excloo.studio" || back.Query().Get("code") == "" {
			t.Fatalf("signed in to %s", back)
		}
		return back.Query().Get("code")
	}
	// A failed sign-in returns to the app too, though only a finished one carries a code.
	if back := location("/api/auth/callback?code=fixture-code&state=forged~app"); back.String() != "com.excloo.studio://sign-in?sign-in=failed" {
		t.Fatalf("a failed sign-in went to %s", back)
	}

	appToken(t, f, auth.TokenRequest{Code: signIn(), CodeVerifier: verifier + "x"}, 400)
	code := signIn()
	bearer := appToken(t, f, auth.TokenRequest{Code: code, CodeVerifier: verifier}, 200)
	appToken(t, f, auth.TokenRequest{Code: code, CodeVerifier: verifier}, 400)
	if me := apitest.ReadJSON[store.Account](t, apitest.Request(t, f, "GET", "/api/me", "", bearer, 200)); me.Name != "Studio Member" {
		t.Fatalf("signed in as %+v", me)
	}
	apitest.Request(t, f, "GET", "/api/events", "", bearer, 200).Body.Close()
	// Studio's own pages open in the app with the same session as their cookie.
	apitest.Request(t, f, "GET", "/api/me", "", map[string]string{"Cookie": "studio_session=" + bearer["Authorization"][len("Bearer "):]}, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/auth/logout", "", bearer, 204).Body.Close()
	apitest.Request(t, f, "GET", "/api/me", "", bearer, 401).Body.Close()
}

func TestAppSignsInWithAPassword(t *testing.T) {
	t.Parallel()
	db := openStore(t)
	browser := signInStudio(t, db, config.Auth{Mode: "local"})
	web, app := browser(), browser()
	apitest.Request(t, web, "POST", "/api/sign-in/set-up", `{"username":"ada","password":"correct horse"}`, nil, 204).Body.Close()
	appToken(t, app, auth.TokenRequest{Username: "ada", Password: "wrong horse"}, 401)
	appToken(t, app, auth.TokenRequest{}, 401)
	bearer := appToken(t, app, auth.TokenRequest{Username: "ada", Password: "correct horse"}, 200)
	apitest.Request(t, app, "PUT", "/api/me/password", `{"current":"correct horse","password":"battery staple"}`, bearer, 204).Body.Close()
	apitest.Request(t, app, "GET", "/api/me", "", bearer, 200).Body.Close()
	apitest.Request(t, web, "GET", "/api/me", "", nil, 401).Body.Close()
}

func TestAppSignsInToSingleUserStudio(t *testing.T) {
	t.Parallel()
	f := signInStudio(t, openStore(t), config.Auth{Mode: "single-user"})()
	res := apitest.Request(t, f, "GET", "/api/me", "", map[string]string{"Authorization": "Bearer ended"}, http.StatusUnauthorized)
	res.Body.Close()
	if len(res.Cookies()) != 0 {
		t.Fatal("an ended app session was given a cookie")
	}
	apitest.Request(t, f, "GET", "/api/me", "", appToken(t, f, auth.TokenRequest{}, 200), 200).Body.Close()
}
