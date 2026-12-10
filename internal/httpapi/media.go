package httpapi

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) getMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	item, err := a.DB.Media(r.Context(), session.Account.ID, n)
	if err == nil {
		item.Timing, err = a.DB.MediaTiming(r.Context(), session.Account.ID, n)
		item.FileName, item.FileSize = media.FileName(item), a.Media.OriginalSize(item)
	}
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, item)
	}
}

func (a API) trashMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if n, ok := plugin.PathID(w, r, "id", "media"); ok && lookup(w, a.Media.Trash(r.Context(), session.Account.ID, n)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) restoreMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	item, err := a.Media.Restore(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, item)
	}
}

func (a API) purgeMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if n, ok := plugin.PathID(w, r, "id", "media"); ok && lookup(w, a.Media.Purge(r.Context(), session.Account.ID, n, time.Now().UnixMilli())) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) file(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if item, ok := a.ownMedia(w, r, session); ok {
		a.serveMedia(w, r, item, r.URL.Query().Get("size"), false)
	}
}

func (a API) thumb(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if item, ok := a.ownMedia(w, r, session); ok {
		a.Media.EnsureThumbhash(r.Context(), item)
		a.serveMedia(w, r, item, "thumb", false)
	}
}

func (a API) ownMedia(w http.ResponseWriter, r *http.Request, session auth.Session) (store.Media, bool) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return store.Media{}, false
	}
	item, err := a.DB.MediaFile(r.Context(), session.Account.ID, n)
	return item, lookup(w, err)
}

// serveMedia sends an item's original, its "thumb" or its "display" copy.
func (a API) serveMedia(w http.ResponseWriter, r *http.Request, item store.Media, size string, public bool) {
	name, mime := filepath.Base(item.Path), item.MIME
	var file *os.File
	var err error
	switch {
	case size == "thumb":
		file, err = a.Media.Open(item, true)
		name, mime = name+".webp", "image/webp"
	case size == "display" && media.HasDisplay(item):
		file, err = a.Media.Display(r.Context(), item)
		name, mime = name+".display.webp", "image/webp"
		if errors.Is(err, media.ErrNoDisplay) {
			file, err = a.Media.Open(item, false)
			name, mime = filepath.Base(item.Path), item.MIME
		}
	default:
		file, err = a.Media.Open(item, false)
	}
	if errors.Is(err, os.ErrNotExist) {
		plugin.Problem(w, http.StatusNotFound, "Media file not found")
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", mime)
	if !public {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		w.Header().Set("Vary", "Cookie")
	}
	w.Header().Set("ETag", `"`+name+`"`)
	http.ServeContent(w, r, name, time.Time{}, file)
}
