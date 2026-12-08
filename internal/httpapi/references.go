package httpapi

import (
	"bytes"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) listReferences(w http.ResponseWriter, r *http.Request, session auth.Session) {
	before, limit, ok := pagination(w, r)
	if !ok {
		return
	}
	list, err := a.DB.References(r.Context(), session.Account.ID, before, limit+1)
	if lookup(w, err) {
		page(w, list, limit, func(m store.Media) int64 { return m.ID })
	}
}

func (a API) getReference(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "reference")
	if !ok {
		return
	}
	item, err := a.DB.Reference(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		plugin.JSON(w, 200, item)
	}
}

func (a API) referenceRoutes(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	switch r.Method {
	case "POST":
		var form struct {
			MediaID int64    `json:"mediaId"`
			At      *float64 `json:"at,omitempty"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		if form.At != nil {
			item, ok := a.saveFrame(w, r, account, form.MediaID, *form.At)
			if !ok {
				return
			}
			form.MediaID = item.ID
		}
		a.saveReference(w, r, account, form.MediaID)
	case "DELETE":
		n, ok := plugin.PathID(w, r, "id", "reference")
		if ok && lookup(w, a.DB.DeleteReference(ctx, account, n)) {
			a.Events.Publish(account, "reference.deleted", map[string]int64{"id": n})
			w.WriteHeader(204)
		}
	}
}

func (a API) uploadReference(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, failed := a.receiveUploads(w, r, session.Account.ID, "upload")
	if failed != nil {
		plugin.Problem(w, failed.status, failed.message)
		return
	}
	items := []store.Media{}
	for _, result := range results {
		if result.Media == nil {
			continue
		}
		item, err := a.DB.AddReference(r.Context(), session.Account.ID, result.Media.ID)
		if !lookup(w, err) {
			return
		}
		a.Events.Publish(session.Account.ID, "reference.saved", item)
		items = append(items, item)
	}
	if len(items) == 0 {
		plugin.Problem(w, 422, "Studio could not import the references")
		return
	}
	plugin.JSON(w, 201, items)
}

func (a API) saveReference(w http.ResponseWriter, r *http.Request, account, n int64) {
	item, err := a.DB.AddReference(r.Context(), account, n)
	if errors.Is(err, store.ErrNotImage) {
		plugin.Problem(w, 422, "Choose an image as a reference")
		return
	}
	if lookup(w, err) {
		a.Events.Publish(account, "reference.saved", item)
		plugin.JSON(w, 201, item)
	}
}

func (a API) referenceFile(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "reference")
	if !ok {
		return
	}
	item, err := a.DB.Reference(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		a.serveMedia(w, r, item, "", false)
	}
}

func (a API) frame(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	at, err := strconv.ParseFloat(r.URL.Query().Get("at"), 64)
	if err != nil {
		plugin.Problem(w, 400, "Provide a frame position in seconds")
		return
	}
	data, ok := a.videoFrame(w, r, session.Account.ID, n, at)
	if ok {
		w.Header().Set("Content-Type", "image/webp")
		http.ServeContent(w, r, "frame.webp", time.Time{}, bytes.NewReader(data))
	}
}

func (a API) videoFrame(w http.ResponseWriter, r *http.Request, account, n int64, at float64) ([]byte, bool) {
	item, ok := a.frameSource(w, r, account, n, at)
	if !ok {
		return nil, false
	}
	data, err := a.Media.Frame(r.Context(), item, at)
	if err != nil || len(data) == 0 {
		plugin.Problem(w, 422, media.ErrFrame.Error())
		return nil, false
	}
	return data, true
}

func (a API) frameSource(w http.ResponseWriter, r *http.Request, account, n int64, at float64) (store.Media, bool) {
	if errors.Is(media.CheckFrame(store.Media{Kind: "video"}, at), media.ErrFramePosition) {
		plugin.Problem(w, 400, media.ErrFramePosition.Error())
		return store.Media{}, false
	}
	item, err := a.DB.Media(r.Context(), account, n)
	if !lookup(w, err) {
		return store.Media{}, false
	}
	if err := media.CheckFrame(item, at); err != nil {
		plugin.Problem(w, 422, err.Error())
		return store.Media{}, false
	}
	return item, true
}

func (a API) saveFrame(w http.ResponseWriter, r *http.Request, account, n int64, at float64) (store.Media, bool) {
	item, ok := a.frameSource(w, r, account, n, at)
	if !ok {
		return item, false
	}
	saved, err := a.Media.SaveFrame(r.Context(), item, at)
	if errors.Is(err, media.ErrFrame) {
		plugin.Problem(w, 422, err.Error())
		return saved, false
	}
	return saved, lookup(w, err)
}

// keepFrame saves a video frame to the gallery as an image (Save Frame as Image).
func (a API) keepFrame(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var form struct {
		At float64 `json:"at"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if item, ok := a.saveFrame(w, r, session.Account.ID, n, form.At); ok {
		plugin.JSON(w, 201, item)
	}
}
