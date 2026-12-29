package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"strings"
)

// revalidated are the reads that seldom change, which a browser keeps and asks about again.
var revalidated = map[string]bool{
	"GET /api/gallery/filters":      true,
	"GET /api/library/items/{kind}": true,
	"GET /api/models":               true,
	"GET /api/preferences":          true,
}

// revalidate names what next answers by its content, and answers 304 to a browser that already has it.
func revalidate(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		held := &heldResponse{ResponseWriter: w, status: http.StatusOK}
		next(held, r)
		if held.status == http.StatusOK {
			sum := sha256.Sum256(held.body.Bytes())
			header := w.Header()
			header.Set("Cache-Control", "private, no-cache")
			header.Add("Vary", "Cookie")
			if notModified(w, r, `W/"`+base64.RawURLEncoding.EncodeToString(sum[:16])+`"`) {
				return
			}
		}
		w.WriteHeader(held.status)
		_, _ = w.Write(held.body.Bytes())
	}
}

// heldResponse keeps an answer until its content is known.
type heldResponse struct {
	http.ResponseWriter
	status int
	body   bytes.Buffer
}

func (h *heldResponse) Unwrap() http.ResponseWriter { return h.ResponseWriter }

func (h *heldResponse) WriteHeader(status int) { h.status = status }

func (h *heldResponse) Write(data []byte) (int, error) { return h.body.Write(data) }

// notModified sets the answer's ETag and reports whether the browser already has that copy, having
// answered 304. It comes before any work the answer needs.
func notModified(w http.ResponseWriter, r *http.Request, etag string) bool {
	w.Header().Set("ETag", etag)
	if !matchesETag(r.Header.Get("If-None-Match"), etag) {
		return false
	}
	w.Header().Del("Content-Type")
	w.Header().Del("Content-Length")
	w.WriteHeader(http.StatusNotModified)
	return true
}

// uncached takes back what notModified and the caching headers promised, for work that then failed.
func uncached(w http.ResponseWriter) {
	w.Header().Del("Content-Disposition")
	w.Header().Del("ETag")
	w.Header().Set("Cache-Control", "no-store")
}

// matchesETag reports whether an If-None-Match header names etag, comparing weakly as it must.
func matchesETag(header, etag string) bool {
	if strings.TrimSpace(header) == "*" {
		return true
	}
	etag = strings.TrimPrefix(etag, "W/")
	// Studio's own tags hold no commas.
	for item := range strings.SplitSeq(header, ",") {
		if strings.TrimPrefix(strings.TrimSpace(item), "W/") == etag {
			return true
		}
	}
	return false
}
