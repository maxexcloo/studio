// Package mediafiles is items' own files, in and out of the gallery: serving them with their thumbnails, frames
// and waveforms, uploads, imports and shares, saved references, edits of a video, and export. Finding an item
// and what is said of it are gallery's, and models' and LoRAs' files are Library's.
package mediafiles

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/gallery"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// API is the part of Studio's API for items' files.
type API struct {
	Auth     *auth.Service
	DB       *store.Store
	Media    *media.Files
	Radiance *radiance.Client
	Gallery  gallery.API
}

// Routes are an item's file in each form, then what makes or brings in another.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/media/{id}/file", Handler: plugin.Raw[fileQuery, plugin.File]("binary", a.file)},
		{Pattern: "GET /api/media/{id}/thumb", Handler: plugin.Raw[ranged, plugin.File]("binary", a.thumb)},
		{Pattern: "GET /api/media/{id}/waveform", Handler: plugin.Raw[plugin.None, media.Waveform]("json", a.waveform)},
		{Pattern: "POST /api/media/{id}/mask", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.mask)},
		{Pattern: "GET /api/media/{id}/frame", Handler: plugin.Raw[frameQuery, plugin.File]("binary", a.frame)},
		{Pattern: "GET /api/media/{id}/gif", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.gif)},
		{Pattern: "POST /api/media/{id}/frames", Handler: plugin.HandleStatus(http.StatusCreated, a.keepFrame)},
		{Pattern: "POST /api/media/{id}/video-edit", Handler: plugin.HandleStatus(http.StatusCreated, a.videoEdit)},
		{Pattern: "POST /api/media/join", Handler: plugin.HandleStatus(http.StatusCreated, a.joinClips)},
		{Pattern: "POST /api/media/import", Handler: plugin.Raw[plugin.Form, []uploadResult]("json", a.uploadMedia)},
		{Pattern: "POST /api/media/import/url", Handler: plugin.HandleStatus(http.StatusCreated, a.importURL)},
		{Pattern: "POST /share", Handler: plugin.Public[plugin.Form, plugin.None]("redirect", a.shareTarget)},
		{Pattern: "POST /api/reference-assets/from-gallery", Handler: plugin.HandleStatus(http.StatusCreated, a.saveReference)},
		{Pattern: "POST /api/reference-assets/upload", Handler: plugin.Raw[plugin.Form, []uploadResult]("json", a.uploadReference)},
		{Pattern: "GET /api/gallery/export", Handler: plugin.Raw[exportQuery, plugin.File]("binary", a.Export)},
	}
}
