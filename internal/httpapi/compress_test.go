package httpapi

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestCompressionShrinksOnlyLargeJSON(t *testing.T) {
	t.Parallel()
	large := `{"text":"` + strings.Repeat("the same words ", 400) + `"}`
	answer := func(contentType, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", contentType)
			// In pieces, as an encoder writes them.
			for len(body) > 0 {
				n := min(700, len(body))
				_, _ = io.WriteString(w, body[:n])
				body = body[n:]
			}
		}
	}
	get := func(handler http.HandlerFunc, headers map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/x", nil)
		r.Header.Set("Accept-Encoding", "gzip, br")
		for name, value := range headers {
			r.Header.Set(name, value)
		}
		w := httptest.NewRecorder()
		compressed(handler).ServeHTTP(w, r)
		return w
	}
	w := get(answer("application/json", large), nil)
	if w.Header().Get("Content-Encoding") != "gzip" || w.Header().Get("Vary") != "Accept-Encoding" || w.Body.Len() >= len(large)/2 {
		t.Fatalf("large JSON: %d bytes, %v", w.Body.Len(), w.Header())
	}
	reader, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := io.ReadAll(reader); err != nil || string(got) != large {
		t.Fatalf("decompressed to %d bytes: %v", len(got), err)
	}
	for name, plain := range map[string]*httptest.ResponseRecorder{
		"small":       get(answer("application/json", `{"ok":true}`), nil),
		"image":       get(answer("image/webp", large), nil),
		"video":       get(answer("video/mp4", large), nil),
		"audio":       get(answer("audio/mpeg", large), nil),
		"binary":      get(answer("application/octet-stream", large), nil),
		"stream":      get(answer("text/event-stream", large), nil),
		"untyped":     get(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, large) }, nil),
		"range":       get(answer("application/json", large), map[string]string{"Range": "bytes=0-10"}),
		"no gzip":     get(answer("application/json", large), map[string]string{"Accept-Encoding": "identity"}),
		"gzip banned": get(answer("application/json", large), map[string]string{"Accept-Encoding": "gzip;q=0"}),
	} {
		if plain.Header().Get("Content-Encoding") != "" || plain.Body.Len() == 0 || plain.Code != 200 {
			t.Errorf("%s: %d, %d bytes, %v", name, plain.Code, plain.Body.Len(), plain.Header())
		}
	}
	w = get(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }, nil)
	if w.Code != http.StatusNoContent || w.Body.Len() != 0 {
		t.Errorf("no content: %d %q", w.Code, w.Body)
	}
	w = get(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTeapot)
		_, _ = io.WriteString(w, `{}`)
	}, nil)
	if w.Code != http.StatusTeapot || w.Body.String() != "{}" {
		t.Errorf("a small body's status: %d %q", w.Code, w.Body)
	}
}

// A stream behind the compressor still flushes each event and sets the connection's deadlines.
func TestCompressionLeavesStreamsTheirController(t *testing.T) {
	t.Parallel()
	held := make(chan struct{})
	server := httptest.NewServer(compressed(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		controller := http.NewResponseController(w)
		if err := controller.SetWriteDeadline(time.Now().Add(time.Minute)); err != nil {
			t.Errorf("write deadline: %v", err)
		}
		if err := controller.SetReadDeadline(time.Now().Add(time.Minute)); err != nil {
			t.Errorf("read deadline: %v", err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: 1\n\n")
		if err := controller.Flush(); err != nil {
			t.Errorf("flush: %v", err)
		}
		<-held
	})))
	defer server.Close()
	defer close(held)
	r, _ := http.NewRequestWithContext(t.Context(), "GET", server.URL, nil)
	r.Header.Set("Accept-Encoding", "gzip")
	res, err := server.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	first := make([]byte, 9)
	if _, err := io.ReadFull(res.Body, first); err != nil || string(first) != "data: 1\n\n" || res.Header.Get("Content-Encoding") != "" {
		t.Fatalf("first event %q, %v, %v", first, res.Header, err)
	}
}

func TestRevalidateAnswersUnchangedReadsWithoutABody(t *testing.T) {
	t.Parallel()
	body, status := `{"a":1}`, 200
	handler := compressed(revalidate(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	get := func(etag string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/models", nil)
		r.Header.Set("Accept-Encoding", "gzip")
		r.Header.Set("If-None-Match", etag)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	first := get("")
	etag := first.Header().Get("ETag")
	if first.Code != 200 || !strings.HasPrefix(etag, `W/"`) || first.Header().Get("Cache-Control") != "private, no-cache" || first.Header().Values("Vary")[0] != "Cookie" {
		t.Fatalf("first read: %d %v", first.Code, first.Header())
	}
	for _, sent := range []string{etag, `"other", ` + etag, strings.TrimPrefix(etag, "W/")} {
		if again := get(sent); again.Code != 304 || again.Body.Len() != 0 || again.Header().Get("ETag") != etag {
			t.Errorf("unchanged with %s: %d %q", sent, again.Code, again.Body)
		}
	}
	body = `{"a":2}`
	if changed := get(etag); changed.Code != 200 || changed.Body.String() != body || changed.Header().Get("ETag") == etag {
		t.Errorf("changed: %d %q %v", changed.Code, changed.Body, changed.Header())
	}
	status = 500
	if failed := get(etag); failed.Code != 500 || failed.Header().Get("ETag") != "" || failed.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("failed: %d %v", failed.Code, failed.Header())
	}
}

func TestWebRevalidatesByContent(t *testing.T) {
	t.Parallel()
	serve := webHandler(fstest.MapFS{
		"index.html":           {Data: []byte("page")},
		"index.html.br":        {Data: []byte("br page")},
		"index.html.gz":        {Data: []byte("gz page")},
		"manifest.webmanifest": {Data: []byte("{}")},
		"sw.js":                {Data: []byte("worker")},
	})
	get := func(path, accept, etag string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Accept-Encoding", accept)
		r.Header.Set("If-None-Match", etag)
		w := httptest.NewRecorder()
		serve(w, r)
		return w
	}
	seen := map[string]bool{}
	for _, c := range [][2]string{{"/", ""}, {"/", "br"}, {"/", "gzip"}, {"/sw.js", "br"}, {"/manifest.webmanifest", ""}} {
		etag := get(c[0], c[1], "").Header().Get("ETag")
		if etag == "" || seen[etag] {
			t.Errorf("%v has the ETag %q", c, etag)
		}
		seen[etag] = true
		if again := get(c[0], c[1], etag); again.Code != 304 || again.Body.Len() != 0 {
			t.Errorf("%v again: %d %q", c, again.Code, again.Body)
		}
	}
	if other := get("/", "gzip", get("/", "br", "").Header().Get("ETag")); other.Code != 200 {
		t.Errorf("another encoding's ETag answered %d", other.Code)
	}
}
