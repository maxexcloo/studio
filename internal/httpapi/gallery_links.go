package httpapi

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) views(w http.ResponseWriter, r *http.Request, session auth.Session) {
	owner := session.Account.ID
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		views, err := a.DB.Views(r.Context(), owner)
		if lookup(w, err) {
			plugin.JSON(w, http.StatusOK, views)
		}
	case http.MethodDelete:
		id := r.PathValue("view")
		if lookup(w, a.DB.DeleteView(r.Context(), owner, id)) {
			a.Events.Publish(owner, "gallery.view.deleted", map[string]string{"id": id})
			w.WriteHeader(http.StatusNoContent)
		}
	default:
		var form struct {
			Name    string
			Filters store.GalleryFilter
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		form.Name = strings.TrimSpace(form.Name)
		if form.Name == "" || len(form.Name) > 80 || !a.filterValid(form.Filters) {
			plugin.Problem(w, http.StatusBadRequest, "Provide a view name and valid filters")
			return
		}
		id := r.PathValue("view")
		status := http.StatusOK
		if id == "" {
			id = rand.Text()
			status = http.StatusCreated
		}
		if len(id) > 128 {
			plugin.Problem(w, http.StatusBadRequest, "Invalid view ID")
			return
		}
		raw, err := json.Marshal(form.Filters)
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		view := store.View{ID: id, Name: form.Name, Filters: raw}
		if err := a.DB.PutView(r.Context(), owner, view); lookup(w, err) {
			if view.Count, err = a.DB.CountGallery(r.Context(), owner, form.Filters); !lookup(w, err) {
				return
			}
			a.Events.Publish(owner, "gallery.view.saved", view)
			plugin.JSON(w, status, view)
		}
	}
}

func (a API) shares(w http.ResponseWriter, r *http.Request, session auth.Session) {
	item, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	owner := session.Account.ID
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		if _, err := a.DB.Media(r.Context(), owner, item); !lookup(w, err) {
			return
		}
		links, err := a.DB.Shares(r.Context(), owner, item)
		if lookup(w, err) {
			out := make([]struct {
				store.Share
				URL string `json:"url,omitempty"`
			}, len(links))
			for i, link := range links {
				out[i].Share = link
				if link.Salt != "" {
					out[i].URL = a.shareURL(a.shareToken(link))
				}
			}
			plugin.JSON(w, http.StatusOK, out)
		}
	case http.MethodPost:
		link := store.Share{ID: rand.Text(), CreatedAt: time.Now().UnixMilli()}
		token := rand.Text() + rand.Text()
		if a.ShareKey != nil {
			link.Salt = rand.Text()
			token = a.shareToken(link)
		}
		if lookup(w, a.DB.CreateShare(r.Context(), owner, item, link, token)) {
			a.Events.Publish(owner, "media.share.created", map[string]any{"id": link.ID, "mediaId": item})
			plugin.JSON(w, http.StatusCreated, struct {
				store.Share
				URL string `json:"url"`
			}{link, a.shareURL(token)})
		}
	case http.MethodDelete:
		key := r.PathValue("share")
		if lookup(w, a.DB.RevokeShare(r.Context(), owner, item, key)) {
			a.Events.Publish(owner, "media.share.revoked", map[string]any{"id": key, "mediaId": item})
			w.WriteHeader(http.StatusNoContent)
		}
	}
}

// shareToken derives a signed link's token, so only its hash and salt are stored.
func (a API) shareToken(link store.Share) string {
	mac := hmac.New(sha256.New, a.ShareKey)
	mac.Write([]byte(link.ID + "\x00" + link.Salt))
	return hex.EncodeToString(mac.Sum(nil))
}

func (a API) shareURL(token string) string {
	return strings.TrimRight(a.PublicURL, "/") + "/share/" + token
}

func (a API) publicShare(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	token := r.PathValue("token")
	item, err := a.DB.SharedMedia(r.Context(), token)
	if !lookup(w, err) {
		return
	}
	switch r.PathValue("part") {
	case "file", "thumb":
		size := ""
		if r.PathValue("part") == "thumb" {
			size = "thumb"
		}
		a.serveMedia(w, r, item, size, true)
	case "":
		base := "/api/shares/" + token
		plugin.JSON(w, http.StatusOK, map[string]any{
			"title": sharedTitle(item), "kind": item.Kind, "width": item.Width, "height": item.Height, "duration": item.Duration,
			"mime": item.MIME, "fileName": media.FileName(item), "createdAt": item.CreatedAt,
			"file": base + "/file", "thumbnail": base + "/thumb",
		})
	default:
		plugin.Problem(w, http.StatusNotFound, "Share route not found")
	}
}
