package httpapi

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) getMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	item, err := a.DB.Media(r.Context(), session.Account.ID, n)
	if err == nil {
		item.Timing, err = a.DB.MediaTiming(r.Context(), session.Account.ID, n)
	}
	if lookup(w, err) {
		send(w, http.StatusOK, item)
	}
}

func (a API) trashMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if n, ok := id(w, r); ok && lookup(w, a.Media.Trash(r.Context(), session.Account.ID, n)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) restoreMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	item, err := a.Media.Restore(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		send(w, http.StatusOK, item)
	}
}

func (a API) purgeMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if n, ok := id(w, r); ok && lookup(w, a.Media.Purge(r.Context(), session.Account.ID, n, time.Now().UnixMilli())) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) file(thumb bool) handler {
	return func(w http.ResponseWriter, r *http.Request, session auth.Session) {
		n, ok := id(w, r)
		if !ok {
			return
		}
		item, err := a.DB.Media(r.Context(), session.Account.ID, n)
		if !lookup(w, err) {
			return
		}
		a.serveMedia(w, r, item, thumb, false)
	}
}

func (a API) serveMedia(w http.ResponseWriter, r *http.Request, item store.Media, thumb, public bool) {
	file, err := a.Media.Open(item, thumb)
	if errors.Is(err, os.ErrNotExist) {
		problem(w, http.StatusNotFound, "Media file not found")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	defer file.Close()
	name, mime := filepath.Base(item.Path), item.MIME
	if thumb {
		name += ".webp"
		mime = "image/webp"
	}
	w.Header().Set("Content-Type", mime)
	if !public {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		w.Header().Set("Vary", "Cookie")
	}
	w.Header().Set("ETag", `"`+name+`"`)
	http.ServeContent(w, r, name, time.Time{}, file)
}
