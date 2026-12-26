package radiance

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProxyRewritesSameOriginRedirectsAndStripsForwardedHeaders(t *testing.T) {
	t.Parallel()
	var gotHeaders http.Header
	var gotPath string
	var upstream *httptest.Server
	upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHeaders = r.Header.Clone()
		gotPath = r.URL.Path
		switch r.URL.Path {
		case "/sub/abs-redirect":
			http.Redirect(w, r, upstream.URL+"/sub/dashboard?tab=1#live", http.StatusFound)
		case "/sub/ext-redirect":
			http.Redirect(w, r, "https://example.com/elsewhere", http.StatusFound)
		default:
			_, _ = io.WriteString(w, "ok")
		}
	}))
	defer upstream.Close()

	proxy := New(upstream.URL+"/sub", "secret").Proxy("/admin/radiance")

	req := httptest.NewRequest(http.MethodGet, "/admin/radiance/abs-redirect", nil)
	req.Header.Set("Forwarded", "for=1.2.3.4")
	req.Header.Set("X-Real-Ip", "1.2.3.4")
	req.Header.Set("Proxy-Authorization", "Basic secret")
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/admin/radiance/dashboard?tab=1#live" {
		t.Fatalf("same-origin redirect = %d %q", rec.Code, rec.Header().Get("Location"))
	}
	if gotPath != "/sub/abs-redirect" || gotHeaders.Get("Forwarded") != "" || gotHeaders.Get("X-Real-Ip") != "" ||
		gotHeaders.Get("Proxy-Authorization") != "" || gotHeaders.Get("Authorization") != "Bearer secret" {
		t.Fatalf("upstream headers = %v path = %q", gotHeaders, gotPath)
	}

	rec = httptest.NewRecorder()
	proxy.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/admin/radiance/ext-redirect", nil))
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "https://example.com/elsewhere" {
		t.Fatalf("external redirect = %d %q", rec.Code, rec.Header().Get("Location"))
	}
}
