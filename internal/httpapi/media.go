package httpapi

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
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
		if item.Kind == "video" {
			// A file ffprobe can't read goes without its frame rate.
			item.FrameRate, _ = a.Media.FrameRate(r.Context(), item)
		}
	}
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, item)
	}
}

func (a API) deleteMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if n, ok := plugin.PathID(w, r, "id", "media"); ok && lookup(w, a.Media.Delete(r.Context(), session.Account.ID, n)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) file(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if item, ok := a.ownMedia(w, r, session); ok {
		a.serveMedia(w, r, item, r.URL.Query().Get("size"))
	}
}

// mask answers a grey PNG mask of a picture's subject, from the first mask model Radiance lists.
func (a API) mask(w http.ResponseWriter, r *http.Request, session auth.Session) {
	item, ok := a.ownMedia(w, r, session)
	if !ok {
		return
	}
	if item.Kind != "image" {
		plugin.Problem(w, http.StatusBadRequest, "Only a picture can be masked")
		return
	}
	models, err := a.Radiance.Catalogue(r.Context(), a.DB, session.Account)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.Capabilities.Mask })
	if i < 0 {
		plugin.Problem(w, http.StatusNotFound, "Radiance has no mask model")
		return
	}
	file, err := a.Media.Open(item, false)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	defer file.Close()
	picture, err := io.ReadAll(file)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	png, err := a.Radiance.Mask(r.Context(), models[i].ID, picture, item.MIME)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	_, _ = w.Write(png)
}

func (a API) thumb(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if item, ok := a.ownMedia(w, r, session); ok {
		a.Media.EnsureThumbhash(r.Context(), item)
		a.serveMedia(w, r, item, "thumb")
	}
}

// waveform answers a clip's loudness across its length, which never changes.
func (a API) waveform(w http.ResponseWriter, r *http.Request, session auth.Session) {
	item, ok := a.ownMedia(w, r, session)
	if !ok {
		return
	}
	if item.Kind != "audio" {
		plugin.Problem(w, http.StatusBadRequest, "Only a clip has a waveform")
		return
	}
	wave, err := a.Media.Waveform(r.Context(), item)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Vary", "Cookie")
	plugin.JSON(w, http.StatusOK, wave)
}

func (a API) ownMedia(w http.ResponseWriter, r *http.Request, session auth.Session) (store.Media, bool) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return store.Media{}, false
	}
	item, err := a.DB.MediaFile(r.Context(), session.Account.ID, n)
	return item, lookup(w, err)
}

// serveMedia sends an item's original, its "thumb", its "display" copy, or its original "clean" of
// the prompt and settings its file holds.
func (a API) serveMedia(w http.ResponseWriter, r *http.Request, item store.Media, size string) {
	name, mime, cache := filepath.Base(item.Path), item.MIME, "private, max-age=31536000, immutable"
	var file *os.File
	var err error
	switch {
	case size == "thumb":
		file, err = a.Media.Open(item, true)
		name, mime = name+".webp", "image/webp"
	case size == "display" && media.HasDisplay(item):
		file, err = a.Media.Display(r.Context(), item)
		name, mime = name+".display.webp", "image/webp"
		if item.Kind == "video" {
			name, mime = filepath.Base(item.Path)+".playback.mp4", "video/mp4"
		}
		if errors.Is(err, media.ErrNoDisplay) {
			file, err = a.Media.Open(item, false)
			name, mime = filepath.Base(item.Path), item.MIME
			// A video's copy may come later, so the browser asks again rather than keeping the original.
			if item.Kind == "video" {
				cache = "private, no-cache"
			}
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
	var content io.ReadSeeker = file
	if size == "clean" {
		var stripped bool
		if content, stripped = media.StripMetadata(file); stripped {
			name += ".clean"
		}
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", cache)
	w.Header().Set("Vary", "Cookie")
	w.Header().Set("ETag", `"`+name+`"`)
	http.ServeContent(w, r, name, time.Time{}, content)
}
