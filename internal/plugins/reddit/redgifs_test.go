package reddit

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRedgifsClipResolvesToItsFile(t *testing.T) {
	var issued, lookups int
	limited := false
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v2/auth/temporary":
			issued++
			fmt.Fprintf(w, `{"token":"fresh%d"}`, issued)
		case limited:
			w.Header().Set("Retry-After", "120")
			w.WriteHeader(http.StatusTooManyRequests)
		case r.Header.Get("Authorization") != "Bearer fresh1":
			w.WriteHeader(http.StatusUnauthorized)
		case r.URL.Path == "/v2/gifs/quietheron":
			lookups++
			io.WriteString(w, `{"gif":{"urls":{"hd":"https://media.redgifs.com/QuietHeron.mp4","sd":"https://media.redgifs.com/QuietHeron-mobile.mp4"}}}`)
		case r.URL.Path == "/v2/gifs/smallfinch":
			io.WriteString(w, `{"gif":{"urls":{"sd":"https://media.redgifs.com/SmallFinch-mobile.mp4"}}}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer api.Close()
	g := newRedgifs()
	g.api = api.URL
	// A token RedGIFs no longer takes is replaced, and the clip asked for again.
	g.token = "stale"
	ctx := context.Background()
	for range 2 {
		if got := g.path(ctx, "/redgifs/QuietHeron"); got != "/redgifs/QuietHeron.mp4" {
			t.Fatalf("clip path = %q", got)
		}
	}
	if issued != 1 || lookups != 1 {
		t.Errorf("tokens issued = %d, lookups = %d; want one of each", issued, lookups)
	}
	if got := g.path(ctx, "/redgifs/smallfinch"); got != "/redgifs/SmallFinch-mobile.mp4" {
		t.Errorf("clip without HD = %q", got)
	}
	// Anything else, a clip RedGIFs doesn't know included, is left for Redlib.
	for _, path := range []string{"/redgifs/gone", "/redgifs/QuietHeron.mp4", "/img/a.png"} {
		if got := g.path(ctx, path); got != path {
			t.Errorf("path(%q) = %q", path, got)
		}
	}
	// Told there were too many requests, it asks nothing more until then.
	limited = true
	g.path(ctx, "/redgifs/another")
	limited = false
	if got := g.path(ctx, "/redgifs/smallfinch2"); got != "/redgifs/smallfinch2" || g.limited.IsZero() {
		t.Errorf("path while limited = %q, limited until %v", got, g.limited)
	}
}
