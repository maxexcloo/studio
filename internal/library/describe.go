package library

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) describe(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["promptAssistant"] {
		respond(w, store.FeatureError("promptAssistant"))
		return
	}
	if l.Models.Vision == "" || l.Media == nil {
		plugin.Problem(w, 503, "Library image description is unavailable")
		return
	}
	id, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	ctx := r.Context()
	if !respond(w, l.Store.CheckModel(ctx, a, l.Models.Vision)) {
		return
	}
	entry, err := l.Store.Media(ctx, a.ID, id)
	if !respond(w, err) {
		return
	}
	if entry.Kind != "image" || entry.DeletedAt != nil || entry.Hidden {
		respond(w, sql.ErrNoRows)
		return
	}
	content, ok := l.imagePreview(w, entry)
	if !ok {
		return
	}
	description, err := l.Radiance.Caption(ctx, l.Models.Vision, content)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]string{"description": description})
}

func (l library) imagePreview(w http.ResponseWriter, entry store.Media) (string, bool) {
	content, err := l.Media.ThumbnailURL(entry, 4<<20)
	if errors.Is(err, media.ErrLargeThumbnail) {
		plugin.Problem(w, 413, "Image preview is too large")
		return "", false
	}
	return content, respond(w, err)
}
