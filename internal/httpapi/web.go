package httpapi

import (
	"bytes"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The web export content-hashes everything under these folders.
var hashedAsset = regexp.MustCompile(`^(_expo/static|assets)/.+[-.][a-zA-Z0-9_-]{8,}(@[0-9]x)?\.[a-zA-Z0-9]+$`)

// The build writes these beside each file they shrink, in order of preference.
var precompressed = []struct{ encoding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}}

func webHandler(files fs.FS) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		data, err := fs.ReadFile(files, name)
		if err != nil && path.Ext(name) == "" && !strings.HasPrefix(name, "assets/") && !strings.HasPrefix(name, "_expo/") && name != "api" {
			name = "index.html"
			data, err = fs.ReadFile(files, name)
		}
		if err != nil {
			http.NotFound(w, r)
			return
		}
		if hashedAsset.MatchString(name) {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if path.Ext(name) == ".webmanifest" {
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		encoded := false
		for _, variant := range precompressed {
			if _, err := fs.Stat(files, name+variant.suffix); err != nil {
				continue
			}
			w.Header().Set("Vary", "Accept-Encoding")
			if encoded || !acceptsEncoding(r.Header.Get("Accept-Encoding"), variant.encoding) {
				continue
			}
			if compressed, err := fs.ReadFile(files, name+variant.suffix); err == nil {
				// ServeContent leaves the length out once an encoding is set, so ranges, which
				// would need their own length, are ignored for compressed copies.
				r.Header.Del("Range")
				w.Header().Set("Content-Encoding", variant.encoding)
				w.Header().Set("Content-Length", strconv.Itoa(len(compressed)))
				data, encoded = compressed, true
			}
		}
		// ServeContent types the body by the original name, so a compressed copy keeps its type.
		http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
	}
}

// acceptsEncoding reports whether an Accept-Encoding header gives the encoding, or a wildcard
// that does not exclude it, a non-zero quality.
func acceptsEncoding(header, encoding string) bool {
	wildcard := false
	for item := range strings.SplitSeq(header, ",") {
		token, params, _ := strings.Cut(item, ";")
		token = strings.ToLower(strings.TrimSpace(token))
		if token != encoding && token != "*" {
			continue
		}
		accepted := true
		for param := range strings.SplitSeq(params, ";") {
			key, value, _ := strings.Cut(param, "=")
			if strings.EqualFold(strings.TrimSpace(key), "q") {
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				accepted = err == nil && q > 0
			}
		}
		if token == encoding {
			return accepted
		}
		wildcard = accepted
	}
	return wildcard
}
