package httpapi

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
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
