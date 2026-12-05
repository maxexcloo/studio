package httpapi

import (
	"bytes"
	"crypto/rand"
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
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
	n, ok := id(w, r)
	if !ok {
		return
	}
	item, err := a.DB.Reference(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		send(w, 200, item)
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
		if !decode(w, r, &form) {
			return
		}
		if form.At != nil {
			result, ok := a.videoFrame(w, r, account, form.MediaID, *form.At)
			if !ok {
				return
			}
			item, err := a.Media.Ingest(ctx, rand.Text(), media.Input{Record: store.Media{
				AccountID: account, Kind: "image", MIME: "image/webp", Source: "upload",
				Title: "Video Frame", ParentID: &form.MediaID, Params: []byte("{}"),
			}, Body: io.NopCloser(bytes.NewReader(result))})
			if !lookup(w, err) {
				return
			}
			form.MediaID = item.ID
		}
		a.saveReference(w, r, account, form.MediaID)
	case "DELETE":
		n, ok := id(w, r)
		if ok && lookup(w, a.DB.DeleteReference(ctx, account, n)) {
			a.Events.Publish(account, "reference.deleted", map[string]int64{"id": n})
			w.WriteHeader(204)
		}
	}
}

func (a API) uploadReference(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, ok := a.receiveUploads(w, r, session.Account.ID)
	if !ok {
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
		problem(w, 422, "Studio could not import the references")
		return
	}
	send(w, 201, items)
}

func (a API) saveReference(w http.ResponseWriter, r *http.Request, account, n int64) {
	item, err := a.DB.AddReference(r.Context(), account, n)
	if errors.Is(err, store.ErrNotImage) {
		problem(w, 422, "Choose an image as a reference")
		return
	}
	if lookup(w, err) {
		a.Events.Publish(account, "reference.saved", item)
		send(w, 201, item)
	}
}

func (a API) referenceFile(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	item, err := a.DB.Reference(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		a.serveMedia(w, r, item, false, false)
	}
}

func (a API) frame(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	at, err := strconv.ParseFloat(r.URL.Query().Get("at"), 64)
	if err != nil {
		problem(w, 400, "Provide a frame position in seconds")
		return
	}
	data, ok := a.videoFrame(w, r, session.Account.ID, n, at)
	if ok {
		w.Header().Set("Content-Type", "image/webp")
		http.ServeContent(w, r, "frame.webp", time.Time{}, bytes.NewReader(data))
	}
}

func (a API) videoFrame(w http.ResponseWriter, r *http.Request, account, n int64, at float64) ([]byte, bool) {
	if at < 0 || at > 21600 || math.IsNaN(at) {
		problem(w, 400, "Invalid video frame position")
		return nil, false
	}
	item, err := a.DB.Media(r.Context(), account, n)
	if !lookup(w, err) {
		return nil, false
	}
	if item.Kind != "video" || item.DeletedAt != nil || item.Duration > 0 && at >= item.Duration {
		problem(w, 422, "Frame is outside an available video")
		return nil, false
	}
	data, err := a.Media.Frame(r.Context(), item, at)
	if err != nil || len(data) == 0 {
		problem(w, 422, "Studio could not read this video frame")
		return nil, false
	}
	return data, true
}
