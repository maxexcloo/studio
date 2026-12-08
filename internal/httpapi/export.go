package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) export(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		mediaSelection
		// Upscaled packs each item's upscaled copy in its place, as the gallery's Show Upscale does.
		Upscaled bool `json:"upscaled,omitempty"`
	}
	if r.Method == "GET" {
		for _, value := range strings.Split(r.URL.Query().Get("ids"), ",") {
			id, err := strconv.ParseInt(value, 10, 64)
			if err != nil {
				plugin.Problem(w, 400, "Invalid export selection")
				return
			}
			form.IDs = append(form.IDs, id)
		}
	} else if !plugin.Decode(w, r, &form) {
		return
	}
	if !store.ValidSelection(form.IDs) {
		plugin.Problem(w, 400, "Choose up to 100 unique media IDs")
		return
	}
	items, err := a.DB.VisibleMedia(r.Context(), session.Account.ID, form.IDs)
	if !lookup(w, err) {
		return
	}
	for i, item := range items {
		if form.Upscaled && item.UpscaleID != nil {
			if items[i], err = a.DB.Media(r.Context(), session.Account.ID, *item.UpscaleID); !lookup(w, err) {
				return
			}
		}
	}
	a.Media.Export(r.Context(), w, items)
}
