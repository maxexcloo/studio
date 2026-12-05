package httpapi

import (
	"bytes"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/maxexcloo/studio/app"
)

// The web export content-hashes everything under these folders.
var hashedAsset = regexp.MustCompile(`^(_expo/static|assets)/.+[-.][a-zA-Z0-9_-]{8,}(@[0-9]x)?\.[a-zA-Z0-9]+$`)

func serveWeb(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if name == "" {
		name = "index.html"
	}
	data, err := fs.ReadFile(app.Files, name)
	if err != nil && path.Ext(name) == "" && !strings.HasPrefix(name, "assets/") && !strings.HasPrefix(name, "_expo/") && name != "api" {
		name = "index.html"
		data, err = fs.ReadFile(app.Files, name)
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
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}
