package mediafiles

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/serving"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

type referenceForm struct {
	MediaID int64    `json:"mediaId"`
	At      *float64 `json:"at,omitempty"`
}

func (a API) saveReference(ctx context.Context, account accounts.Account, in referenceForm) (items.Media, error) {
	if in.At != nil {
		item, err := a.saveFrame(ctx, account.ID, in.MediaID, *in.At)
		if err != nil {
			return items.Media{}, err
		}
		in.MediaID = item.ID
	}
	return a.addReference(ctx, account.ID, in.MediaID)
}

func (a API) addReference(ctx context.Context, account, id int64) (items.Media, error) {
	item, err := a.Gallery.Actions.AddReference(ctx, account, id)
	return item, gallery.Error(err)
}

func (a API) uploadReference(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	results, err := a.receiveUploads(w, r, account.ID, "upload")
	if !core.Lookup(w, err) {
		return
	}
	// Pictures also join the saved references; a clip or sound is chosen from the gallery as it is.
	for i, result := range results {
		if result.Media == nil || result.Media.Kind != "image" {
			continue
		}
		item, err := a.addReference(r.Context(), account.ID, result.Media.ID)
		if !core.Lookup(w, err) {
			return
		}
		results[i].Media = &item
	}
	plugin.JSON(w, 201, results)
}

type frameQuery struct {
	At string `json:"-" query:"at"`
}

func (a API) frame(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	at, err := strconv.ParseFloat(r.URL.Query().Get("at"), 64)
	if err != nil {
		plugin.Problem(w, 400, "Provide a frame position in seconds")
		return
	}
	item, err := a.Gallery.Actions.FrameSource(r.Context(), account.ID, n, at)
	if !core.Lookup(w, gallery.Error(err)) {
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Vary", "Cookie")
	if serving.NotModified(w, r, fmt.Sprintf(`"%s@%.3f.webp"`, filepath.Base(item.Path), at)) {
		return
	}
	data, err := a.Media.Frame(r.Context(), item, at)
	if err != nil || len(data) == 0 {
		serving.Uncached(w)
		plugin.Problem(w, 422, media.ErrFrame.Error())
		return
	}
	w.Header().Set("Content-Type", "image/webp")
	http.ServeContent(w, r, "frame.webp", time.Time{}, bytes.NewReader(data))
}

func (a API) saveFrame(ctx context.Context, account, id int64, at float64) (items.Media, error) {
	saved, err := a.Gallery.Actions.SaveFrame(ctx, account, id, &at)
	return saved, gallery.Error(err)
}

type frameForm struct {
	gallery.MediaID
	At float64 `json:"at"`
}

// keepFrame saves a video frame to the gallery as an image (Save Frame as Image).
func (a API) keepFrame(ctx context.Context, account accounts.Account, in frameForm) (items.Media, error) {
	return a.saveFrame(ctx, account.ID, in.ID, in.At)
}
