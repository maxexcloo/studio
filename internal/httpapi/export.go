package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// exportPage is how many items a whole-gallery export reads at a time.
const exportPage = 200

// export packs a selection of up to 100 items, or with GET and no ids every item the gallery
// filter in the query matches, streamed a page at a time.
func (a API) export(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		mediaSelection
		// Upscaled packs each item's upscaled copy in its place, as the gallery's Show Upscale does.
		Upscaled bool `json:"upscaled,omitempty"`
	}
	owner := session.Account.ID
	query := r.URL.Query()
	if r.Method == "GET" {
		if raw := query.Get("upscaled"); raw != "" {
			upscaled, err := strconv.ParseBool(raw)
			if err != nil {
				plugin.Problem(w, 400, "Invalid export selection")
				return
			}
			form.Upscaled = upscaled
		}
		if query.Get("ids") == "" {
			f, err := a.parseGallery(query)
			if err != nil {
				plugin.Problem(w, 400, "Invalid gallery filter")
				return
			}
			// The archive's order doesn't matter, and newest first pages by time, so items
			// arriving meanwhile shift nothing.
			f.Sort, f.Seed = "newest", ""
			name := map[string]string{"image": "Studio Images ", "video": "Studio Videos "}[f.Kind]
			if name == "" {
				name = "Studio Gallery "
			}
			a.Media.Export(r.Context(), w, name+time.Now().Format(time.DateOnly), a.shown(r, owner, form.Upscaled, func(yield func([]store.Media) error) error {
				var cursor *store.GalleryPosition
				for {
					items, err := a.DB.Gallery(r.Context(), owner, f, cursor, exportPage)
					if err != nil {
						return err
					}
					if len(items) == 0 {
						return nil
					}
					if err := yield(items); err != nil {
						return err
					}
					last := items[len(items)-1]
					cursor = &store.GalleryPosition{Time: last.CreatedAt, ID: last.ID}
				}
			}))
			return
		}
		for _, value := range strings.Split(query.Get("ids"), ",") {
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
	items, err := a.DB.VisibleMedia(r.Context(), owner, form.IDs)
	if !lookup(w, err) {
		return
	}
	a.Media.Export(r.Context(), w, "Studio Export", a.shown(r, owner, form.Upscaled, media.Items(items)))
}

// shown swaps each item for its upscaled copy when the export follows Show Upscale.
func (a API) shown(r *http.Request, owner int64, upscaled bool, pages media.Pages) media.Pages {
	if !upscaled {
		return pages
	}
	return func(yield func([]store.Media) error) error {
		return pages(func(items []store.Media) error {
			out := make([]store.Media, len(items))
			for i, item := range items {
				out[i] = item
				if item.UpscaleID == nil {
					continue
				}
				var err error
				if out[i], err = a.DB.Media(r.Context(), owner, *item.UpscaleID); err != nil {
					return err
				}
			}
			return yield(out)
		})
	}
}
