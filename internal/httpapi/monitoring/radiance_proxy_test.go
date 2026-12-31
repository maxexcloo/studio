package monitoring_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestRadianceProxyAuthAndHeaderHygiene(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var gotPath, gotQuery, gotAuth, gotCookie, gotOrigin, gotReferer string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		gotAuth = r.Header.Get("Authorization")
		gotCookie = r.Header.Get("Cookie")
		gotOrigin = r.Header.Get("Origin")
		gotReferer = r.Header.Get("Referer")
		mu.Unlock()
		w.Header().Set("Set-Cookie", "upstream=secret")
		w.Header().Set("WWW-Authenticate", `Bearer realm="radiance"`)
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/dashboard", http.StatusFound)
		case "/history":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"keep_s":3600,"t":[],"c":{},"live":null}`)
		default:
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, `<!doctype html><title>radiance</title>`)
		}
	}))
	defer upstream.Close()

	db, err := apitest.OpenDB(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "local"}, "http://studio.example")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := auth.CreateAdmin(t.Context(), db, "admin", "secret-pass-1"); err != nil {
		t.Fatal(err)
	}
	handler := (httpapi.API{
		Auth:      accounts,
		DB:        db,
		Events:    events.New(),
		Radiance:  radiance.New(upstream.URL, "super-secret-radiance-key"),
		PublicURL: "http://studio.example",
	}).Handler()

	signIn := func(username, password string) string {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/sign-in", strings.NewReader(`{"username":"`+username+`","password":"`+password+`"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://studio.example")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("sign in %s: status %d: %s", username, rec.Code, rec.Body.String())
		}
		cookies := rec.Result().Cookies()
		if len(cookies) == 0 {
			t.Fatalf("sign in %s: missing session cookie", username)
		}
		return cookies[0].String()
	}
	adminCookie := signIn("admin", "secret-pass-1")

	// Create a non-admin member account.
	{
		req := httptest.NewRequest("POST", "/api/admin/accounts", strings.NewReader(`{"name":"Member","subject":"member","role":"user","password":"secret-pass-2"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://studio.example")
		req.Header.Set("Cookie", adminCookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create member: status %d: %s", rec.Code, rec.Body.String())
		}
	}
	memberCookie := signIn("member", "secret-pass-2")

	// Anonymous request is refused with 401.
	for _, path := range []string{"/admin/radiance", "/admin/radiance/", "/admin/radiance/history", "/api/admin/radiance/history"} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("anonymous GET %s = %d, want 401", path, rec.Code)
		}
	}

	// Non-admin member is refused with 403.
	for _, path := range []string{"/admin/radiance", "/admin/radiance/", "/admin/radiance/history", "/api/admin/radiance/history"} {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Cookie", memberCookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("member GET %s = %d, want 403", path, rec.Code)
		}
	}

	// Admin GET /admin/radiance redirects to /admin/radiance/ preserving query.
	{
		req := httptest.NewRequest("GET", "/admin/radiance?foo=1", nil)
		req.Header.Set("Cookie", adminCookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusTemporaryRedirect || rec.Header().Get("Location") != "/admin/radiance/?foo=1" {
			t.Fatalf("redirect = %d %q", rec.Code, rec.Header().Get("Location"))
		}
	}

	// Admin GET /admin/radiance/history?since=10 strips Studio headers and injects Radiance Bearer key.
	{
		req := httptest.NewRequest("GET", "/admin/radiance/history?since=10", nil)
		req.Header.Set("Cookie", adminCookie)
		req.Header.Set("Origin", "http://studio.example")
		req.Header.Set("Referer", "http://studio.example/administration/radiance")
		req.Header.Set("Authorization", "Bearer attacker-token")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("proxy history status = %d: %s", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Set-Cookie") != "" {
			t.Fatalf("upstream Set-Cookie leaked: %q", rec.Header().Get("Set-Cookie"))
		}
		if rec.Header().Get("WWW-Authenticate") != "" {
			t.Fatalf("upstream WWW-Authenticate leaked: %q", rec.Header().Get("WWW-Authenticate"))
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
		}
		mu.Lock()
		if gotPath != "/history" || gotQuery != "since=10" {
			t.Fatalf("upstream got %s?%s", gotPath, gotQuery)
		}
		if gotAuth != "Bearer super-secret-radiance-key" {
			t.Fatalf("upstream Authorization = %q", gotAuth)
		}
		if gotCookie != "" || gotOrigin != "" || gotReferer != "" {
			t.Fatalf("leaked headers: cookie=%q origin=%q referer=%q", gotCookie, gotOrigin, gotReferer)
		}
		mu.Unlock()
	}

	// Upstream relative redirects stay within /admin/radiance/.
	{
		req := httptest.NewRequest("GET", "/admin/radiance/redirect", nil)
		req.Header.Set("Cookie", adminCookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/admin/radiance/dashboard" {
			t.Fatalf("rewritten redirect = %d %q", rec.Code, rec.Header().Get("Location"))
		}
	}
}
