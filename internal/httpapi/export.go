package httpapi

import (
	"database/sql"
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

// export packs the items given as ids, up to 100, or without ids every item the gallery filter in
// the query matches, streamed a page at a time.
func (a API) export(w http.ResponseWriter, r *http.Request, session auth.Session) {
	owner := session.Account.ID
	query := r.URL.Query()
	// Upscaled packs each item's upscaled copy in its place, as the gallery's Show Upscale does.
	var upscaled bool
	if raw := query.Get("upscaled"); raw != "" {
		var err error
		if upscaled, err = strconv.ParseBool(raw); err != nil {
			plugin.Problem(w, 400, "Invalid export selection")
			return
		}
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
		name := map[string]string{"image": "Studio Images ", "video": "Studio Videos ", "audio": "Studio Audio "}[f.Kind]
		if name == "" {
			name = "Studio Gallery "
		}
		a.Media.Export(r.Context(), w, name+time.Now().Format(time.DateOnly), a.shown(r, owner, upscaled, func(yield func([]store.Media) error) error {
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
	var ids []int64
	for value := range strings.SplitSeq(query.Get("ids"), ",") {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil {
			plugin.Problem(w, 400, "Invalid export selection")
			return
		}
		ids = append(ids, id)
	}
	if !store.ValidSelection(ids) {
		plugin.Problem(w, 400, "Choose up to 100 unique media IDs")
		return
	}
	items, err := a.DB.VisibleMedia(r.Context(), owner, ids)
	if !lookup(w, err) {
		return
	}
	a.Media.Export(r.Context(), w, "Studio Export", a.shown(r, owner, upscaled, media.Items(items)))
}

// shown swaps each item for its upscaled copy when the export follows Show Upscale.
func (a API) shown(r *http.Request, owner int64, upscaled bool, pages media.Pages) media.Pages {
	if !upscaled {
		return pages
	}
	return func(yield func([]store.Media) error) error {
		return pages(func(items []store.Media) error {
			var upscaleIDs []int64
			for _, item := range items {
				if item.UpscaleID != nil {
					upscaleIDs = append(upscaleIDs, *item.UpscaleID)
				}
			}
			var byID map[int64]store.Media
			if len(upscaleIDs) > 0 {
				var err error
				if byID, err = a.DB.MediaByID(r.Context(), owner, upscaleIDs); err != nil {
					return err
				}
			}
			out := make([]store.Media, len(items))
			for i, item := range items {
				if item.UpscaleID != nil {
					copy, ok := byID[*item.UpscaleID]
					if !ok {
						return sql.ErrNoRows
					}
					out[i] = copy
					continue
				}
				out[i] = item
			}
			return yield(out)
		})
	}
}
