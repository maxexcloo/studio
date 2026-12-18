package httpapi

import (
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestWebServesPrecompressedCopies(t *testing.T) {
	t.Parallel()
	files := fstest.MapFS{
		"index.html":                  {Data: []byte("page")},
		"index.html.br":               {Data: []byte("br page")},
		"index.html.gz":               {Data: []byte("gz page")},
		"assets/app-0123456789.js":    {Data: []byte("script")},
		"assets/app-0123456789.js.gz": {Data: []byte("gz script")},
		"manifest.webmanifest":        {Data: []byte("{}")},
		"sw.js":                       {Data: []byte("worker")},
	}
	serve := webHandler(files)
	// The page and worker script are revalidated on every load, so a release is never hidden by a
	// stale copy; only content-hashed files are cached for good.
	const noCache, immutable = "no-cache", "public, max-age=31536000, immutable"
	cases := []struct {
		path, accept, body, encoding, contentType, vary, cache string
	}{
		{"/", "gzip, deflate, br", "br page", "br", "text/html; charset=utf-8", "Accept-Encoding", noCache},
		{"/", "gzip, br;q=0", "gz page", "gzip", "text/html; charset=utf-8", "Accept-Encoding", noCache},
		{"/", "*", "br page", "br", "text/html; charset=utf-8", "Accept-Encoding", noCache},
		{"/", "", "page", "", "text/html; charset=utf-8", "Accept-Encoding", noCache},
		{"/gallery/item", "br", "br page", "br", "text/html; charset=utf-8", "Accept-Encoding", noCache},
		{"/assets/app-0123456789.js", "br, gzip", "gz script", "gzip", "text/javascript; charset=utf-8", "Accept-Encoding", immutable},
		{"/assets/app-0123456789.js", "identity", "script", "", "text/javascript; charset=utf-8", "Accept-Encoding", immutable},
		{"/manifest.webmanifest", "br, gzip", "{}", "", "application/manifest+json", "", noCache},
		{"/sw.js", "br", "worker", "", "text/javascript; charset=utf-8", "", noCache},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", c.path, nil)
		if c.accept != "" {
			r.Header.Set("Accept-Encoding", c.accept)
		}
		w := httptest.NewRecorder()
		serve(w, r)
		h := w.Result().Header
		if w.Code != 200 || w.Body.String() != c.body || h.Get("Content-Encoding") != c.encoding ||
			h.Get("Content-Type") != c.contentType || h.Get("Vary") != c.vary || h.Get("Cache-Control") != c.cache {
			t.Errorf("%s (Accept-Encoding %q): %d %q %v", c.path, c.accept, w.Code, w.Body, h)
		}
	}
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Accept-Encoding", "br")
	r.Header.Set("Range", "bytes=0-1")
	w := httptest.NewRecorder()
	serve(w, r)
	if w.Code != 200 || w.Body.String() != "br page" || w.Result().Header.Get("Content-Length") != "7" {
		t.Errorf("ranged compressed page: %d %q %v", w.Code, w.Body, w.Result().Header)
	}
	w = httptest.NewRecorder()
	serve(w, httptest.NewRequest("GET", "/assets/missing-0123456789.js", nil))
	if w.Code != 404 {
		t.Errorf("missing asset: %d", w.Code)
	}
}
