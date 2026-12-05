package library

import (
	"context"
	"database/sql"
	"encoding/base64"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) describe(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["promptAssistant"] {
		respond(w, store.ErrForbidden)
		return
	}
	if l.visionModel == "" || l.Media == nil {
		plugin.Problem(w, 503, "Library image description is unavailable")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		plugin.Problem(w, 400, "Choose an image")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if !respond(w, l.Store.CheckModel(ctx, a, l.visionModel)) {
		return
	}
	entry, err := l.Store.Media(ctx, a.ID, id)
	if !respond(w, err) {
		return
	}
	if entry.Kind != "image" || entry.DeletedAt != nil {
		respond(w, sql.ErrNoRows)
		return
	}
	content, ok := l.imagePreview(w, entry)
	if !ok {
		return
	}
	description, err := l.Radiance.Caption(ctx, l.visionModel, content)
	if err != nil {
		upstream(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]string{"description": description})
}

func (l library) imagePreview(w http.ResponseWriter, entry store.Media) (string, bool) {
	file, err := l.Media.Open(entry, true)
	if !respond(w, err) {
		return "", false
	}
	defer file.Close()
	const max = 4 << 20
	data, err := io.ReadAll(io.LimitReader(file, max+1))
	if !respond(w, err) {
		return "", false
	}
	if len(data) > max {
		plugin.Problem(w, 413, "Image preview is too large")
		return "", false
	}
	return "data:image/webp;base64," + base64.StdEncoding.EncodeToString(data), true
}
