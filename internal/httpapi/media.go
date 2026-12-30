package httpapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/serving"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

func (a API) getMedia(ctx context.Context, account accounts.Account, in mediaID) (items.Media, error) {
	item, err := a.actions().Item(ctx, account.ID, in.ID)
	return item, core.ItemError(err)
}

func (a API) deleteMedia(ctx context.Context, account accounts.Account, in mediaID) (plugin.None, error) {
	return plugin.None{}, core.ItemError(a.Media.Delete(ctx, account.ID, in.ID))
}

// ranged is a file's request, which http.ServeContent answers a part of when asked.
type ranged struct {
	Range string `json:"-" header:"Range"`
}

type fileQuery struct {
	ranged
	Size string `json:"-" query:"size"`
}

func (a API) file(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	if item, ok := a.ownMedia(w, r, account); ok {
		a.serveMedia(w, r, item, r.URL.Query().Get("size"))
	}
}

// mask answers a grey PNG mask of a picture's subject, from the first mask model Radiance lists.
func (a API) mask(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	item, ok := a.ownMedia(w, r, account)
	if !ok {
		return
	}
	if item.Kind != "image" {
		plugin.Problem(w, http.StatusBadRequest, "Only a picture can be masked")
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
	png, err := a.Radiance.SubjectMask(r.Context(), a.DB.Models, account, picture, item.MIME)
	if errors.Is(err, radiance.ErrNoMaskModel) || errors.Is(err, radiance.ErrMaskModelGone) {
		plugin.Problem(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	_, _ = w.Write(png)
}

func (a API) thumb(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	if item, ok := a.ownMedia(w, r, account); ok {
		a.Media.EnsureThumbhash(r.Context(), item)
		a.serveMedia(w, r, item, "thumb")
	}
}

// waveform answers a clip's loudness across its length, which never changes.
func (a API) waveform(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	item, ok := a.ownMedia(w, r, account)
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

func (a API) ownMedia(w http.ResponseWriter, r *http.Request, account accounts.Account) (items.Media, bool) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return items.Media{}, false
	}
	item, err := a.DB.Items.MediaFile(r.Context(), account.ID, n)
	return item, core.Lookup(w, err)
}

// serveMedia sends an item's original, its "thumb", its "display" copy, or its original "clean" of
// the prompt and settings its file holds.
func (a API) serveMedia(w http.ResponseWriter, r *http.Request, item items.Media, size string) {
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
	if size == "clean" {
		name += ".clean"
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", cache)
	w.Header().Set("Vary", "Cookie")
	if serving.NotModified(w, r, `"`+name+`"`) {
		return
	}
	var content io.ReadSeeker = file
	if size == "clean" {
		content, _ = media.StripMetadata(file)
	}
	http.ServeContent(w, r, name, time.Time{}, content)
}
