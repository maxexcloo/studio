package httpapi

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) listReferences(ctx context.Context, account store.Account, in pageQuery) (listPage[store.Media], error) {
	before, limit, err := in.before()
	if err != nil {
		return listPage[store.Media]{}, err
	}
	list, err := a.DB.References(ctx, account.ID, before, limit+1)
	return pageOf(list, limit, func(m store.Media) int64 { return m.ID }), itemError(err)
}

type referenceForm struct {
	MediaID int64    `json:"mediaId"`
	At      *float64 `json:"at,omitempty"`
}

func (a API) saveReference(ctx context.Context, account store.Account, in referenceForm) (store.Media, error) {
	if in.At != nil {
		item, err := a.saveFrame(ctx, account.ID, in.MediaID, *in.At)
		if err != nil {
			return store.Media{}, err
		}
		in.MediaID = item.ID
	}
	return a.addReference(ctx, account.ID, in.MediaID)
}

func (a API) addReference(ctx context.Context, account, id int64) (store.Media, error) {
	item, err := a.DB.AddReference(ctx, account, id)
	if errors.Is(err, store.ErrNotImage) {
		return store.Media{}, plugin.Refuse(422, "Choose an image as a reference")
	}
	if err == nil {
		store.ReferenceSaved.Publish(a.Events.Publish, account, item)
	}
	return item, itemError(err)
}

func (a API) uploadReference(w http.ResponseWriter, r *http.Request, account store.Account) {
	results, err := a.receiveUploads(w, r, account.ID, "upload")
	if !lookup(w, err) {
		return
	}
	// Pictures also join the saved references; a clip or sound is chosen from the gallery as it is.
	for i, result := range results {
		if result.Media == nil || result.Media.Kind != "image" {
			continue
		}
		item, err := a.addReference(r.Context(), account.ID, result.Media.ID)
		if !lookup(w, err) {
			return
		}
		results[i].Media = &item
	}
	plugin.JSON(w, 201, results)
}

func (a API) referenceFile(w http.ResponseWriter, r *http.Request, account store.Account) {
	n, ok := plugin.PathID(w, r, "id", "reference")
	if !ok {
		return
	}
	item, err := a.DB.Reference(r.Context(), account.ID, n)
	if lookup(w, err) {
		a.serveMedia(w, r, item, "")
	}
}

type frameQuery struct {
	At string `json:"-" query:"at"`
}

func (a API) frame(w http.ResponseWriter, r *http.Request, account store.Account) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	at, err := strconv.ParseFloat(r.URL.Query().Get("at"), 64)
	if err != nil {
		plugin.Problem(w, 400, "Provide a frame position in seconds")
		return
	}
	item, err := a.frameSource(r.Context(), account.ID, n, at)
	if !lookup(w, err) {
		return
	}
	data, err := a.Media.Frame(r.Context(), item, at)
	if err != nil || len(data) == 0 {
		plugin.Problem(w, 422, media.ErrFrame.Error())
		return
	}
	w.Header().Set("Content-Type", "image/webp")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Vary", "Cookie")
	http.ServeContent(w, r, "frame.webp", time.Time{}, bytes.NewReader(data))
}

func (a API) frameSource(ctx context.Context, account, id int64, at float64) (store.Media, error) {
	if errors.Is(media.CheckFrame(store.Media{Kind: "video"}, at), media.ErrFramePosition) {
		return store.Media{}, plugin.ToolError{Message: media.ErrFramePosition.Error()}
	}
	item, err := a.DB.Media(ctx, account, id)
	if err != nil {
		return store.Media{}, itemError(err)
	}
	if err := media.CheckFrame(item, at); err != nil {
		return store.Media{}, plugin.Refuse(422, err.Error())
	}
	return item, nil
}

func (a API) saveFrame(ctx context.Context, account, id int64, at float64) (store.Media, error) {
	item, err := a.frameSource(ctx, account, id, at)
	if err != nil {
		return store.Media{}, err
	}
	saved, err := a.Media.SaveFrame(ctx, item, at)
	if errors.Is(err, media.ErrFrame) {
		err = plugin.Refuse(422, err.Error())
	}
	return saved, itemError(err)
}

type frameForm struct {
	mediaID
	At float64 `json:"at"`
}

// keepFrame saves a video frame to the gallery as an image (Save Frame as Image).
func (a API) keepFrame(ctx context.Context, account store.Account, in frameForm) (store.Media, error) {
	return a.saveFrame(ctx, account.ID, in.ID, in.At)
}
