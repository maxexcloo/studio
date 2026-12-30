// Package serving is how Studio's answers leave it: the web app's own files, answers compressed, and those a
// browser keeps and asks about again. It knows HTTP alone, no route, account or record of Studio's.
package serving

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
)

// The build content-hashes everything under assets/.
var hashedAsset = regexp.MustCompile(`^assets/.+-[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9]+$`)

// The build writes these beside each file they shrink, in order of preference.
var precompressed = []struct{ encoding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}}

// webFile is one file of the build and the copies the build made of it.
type webFile struct {
	name, etag, cache, contentType string
	variants                       []webVariant
}

type webVariant struct {
	encoding, name, etag string
	size                 int64
}

// indexWeb reads the build once, naming each file and compressed copy by its content.
func indexWeb(files fs.FS) (map[string]webFile, error) {
	index := map[string]webFile{}
	sums := map[string]webVariant{}
	err := fs.WalkDir(files, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		file, err := files.Open(name)
		if err != nil {
			return err
		}
		defer file.Close()
		sum := sha256.New()
		size, err := io.Copy(sum, file)
		sums[name] = webVariant{name: name, size: size, etag: `"` + base64.RawURLEncoding.EncodeToString(sum.Sum(nil)) + `"`}
		return err
	})
	for name, raw := range sums {
		file := webFile{name: name, etag: raw.etag, cache: "no-cache"}
		if hashedAsset.MatchString(name) {
			file.cache = "public, max-age=31536000, immutable"
		}
		if path.Ext(name) == ".webmanifest" {
			file.contentType = "application/manifest+json"
		}
		for _, copied := range precompressed {
			if variant, ok := sums[name+copied.suffix]; ok {
				variant.encoding = copied.encoding
				file.variants = append(file.variants, variant)
			}
		}
		index[name] = file
	}
	return index, err
}

// Web serves the web app, each page of it by index.html, from the files the build made.
func Web(files fs.FS) http.HandlerFunc {
	index, err := indexWeb(files)
	if err != nil {
		slog.Error("Reading the web app's files", "error", err)
	}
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
		file, ok := index[name]
		if !ok && path.Ext(name) == "" && !strings.HasPrefix(name, "assets/") && name != "api" {
			file, ok = index["index.html"]
		}
		if !ok {
			http.NotFound(w, r)
			return
		}
		source, etag := file.name, file.etag
		header := w.Header()
		header.Set("Cache-Control", file.cache)
		if file.contentType != "" {
			header.Set("Content-Type", file.contentType)
		}
		if len(file.variants) > 0 {
			header.Set("Vary", "Accept-Encoding")
		}
		for _, variant := range file.variants {
			if !acceptsEncoding(r.Header.Get("Accept-Encoding"), variant.encoding) {
				continue
			}
			// ServeContent leaves the length out once an encoding is set, so ranges, which
			// would need their own length, are ignored for compressed copies.
			r.Header.Del("Range")
			header.Set("Content-Encoding", variant.encoding)
			header.Set("Content-Length", strconv.FormatInt(variant.size, 10))
			source, etag = variant.name, variant.etag
			break
		}
		header.Set("ETag", etag)
		opened, err := files.Open(source)
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		defer opened.Close()
		// An embedded file reads from the binary itself, with nothing copied.
		content, ok := opened.(io.ReadSeeker)
		if !ok {
			plugin.Internal(w, fmt.Errorf("%s can't be sought", source))
			return
		}
		// ServeContent types the body by the original name, so a compressed copy keeps its type.
		http.ServeContent(w, r, file.name, time.Time{}, content)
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
