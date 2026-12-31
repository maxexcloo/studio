package mediafiles

import (
	"database/sql"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/gallery"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// exportPage is how many items a whole-gallery export reads at a time.
const exportPage = 200

// exportQuery is the items given as ids, up to 100; a selection given as query, a gallery listing's
// query string, with upTo and except as the bulk actions take them; or without either every item
// the gallery filter matches.
type exportQuery struct {
	gallery.FilterQuery
	Except string `json:"-" query:"except"`
	IDs    string `json:"-" query:"ids"`
	Query  string `json:"-" query:"query"`
	UpTo   string `json:"-" query:"upTo"`
	// Upscaled packs each item's upscaled copy in its place, as the gallery's Show Upscale does.
	Upscaled string `json:"-" query:"upscaled"`
}

// Export packs the items an exportQuery chooses, all but the ids streamed a page at a time.
func (a API) Export(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	owner := account.ID
	query := r.URL.Query()
	var upscaled bool
	if raw := query.Get("upscaled"); raw != "" {
		var err error
		if upscaled, err = strconv.ParseBool(raw); err != nil {
			plugin.Problem(w, 400, "Invalid export selection")
			return
		}
	}
	chosen := gallery.Selection{Query: query.Get("query")}
	var err error
	if chosen.IDs, err = idList(query.Get("ids")); err == nil {
		chosen.Except, err = idList(query.Get("except"))
	}
	if raw := query.Get("upTo"); raw != "" && err == nil {
		chosen.UpTo, err = strconv.ParseInt(raw, 10, 64)
	}
	if err != nil {
		plugin.Problem(w, 400, "Invalid export selection")
		return
	}
	switch {
	case chosen.Query != "":
		ids, err := a.Gallery.Selected(r.Context(), owner, chosen, false)
		if !plugin.Respond(w, err, "") {
			return
		}
		a.Media.Export(r.Context(), w, "Studio Export", a.shown(r, owner, upscaled, func(yield func([]items.Media) error) error {
			for page := range slices.Chunk(ids, exportPage) {
				byID, err := a.DB.Items.MediaByID(r.Context(), owner, page)
				if err != nil {
					return err
				}
				// An item deleted since it was selected is left out.
				items := make([]items.Media, 0, len(page))
				for _, id := range page {
					if item, ok := byID[id]; ok {
						items = append(items, item)
					}
				}
				if err := yield(items); err != nil {
					return err
				}
			}
			return nil
		}))
	case len(chosen.IDs) > 0:
		if !items.ValidSelection(chosen.IDs) {
			plugin.Problem(w, 400, "Choose up to 100 unique media IDs")
			return
		}
		items, err := a.DB.Items.VisibleMedia(r.Context(), owner, chosen.IDs)
		if !core.Lookup(w, err) {
			return
		}
		a.Media.Export(r.Context(), w, "Studio Export", a.shown(r, owner, upscaled, media.Items(items)))
	default:
		f, err := a.Gallery.ParseFilter(r.Context(), owner, gallery.MediaQueryOf(query).FilterQuery)
		// Discards page by place in their list, which the archive's paging by time can't follow.
		if err != nil || len(f.IDs) > 0 {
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
		a.Media.Export(r.Context(), w, name+time.Now().Format(time.DateOnly), a.shown(r, owner, upscaled, func(yield func([]items.Media) error) error {
			var cursor *listing.GalleryPosition
			for {
				items, err := a.DB.Listing.Gallery(r.Context(), owner, f, cursor, exportPage)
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
				cursor = &listing.GalleryPosition{Time: last.CreatedAt, ID: last.ID}
			}
		}))
	}
}

// idList reads comma-separated IDs; empty gives none.
func idList(raw string) ([]int64, error) {
	if raw == "" {
		return nil, nil
	}
	var ids []int64
	for value := range strings.SplitSeq(raw, ",") {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// shown swaps each item for its upscaled copy when the export follows Show Upscale.
func (a API) shown(r *http.Request, owner int64, upscaled bool, pages media.Pages) media.Pages {
	if !upscaled {
		return pages
	}
	return func(yield func([]items.Media) error) error {
		return pages(func(listed []items.Media) error {
			var upscaleIDs []int64
			for _, item := range listed {
				if item.UpscaleID != nil {
					upscaleIDs = append(upscaleIDs, *item.UpscaleID)
				}
			}
			var byID map[int64]items.Media
			if len(upscaleIDs) > 0 {
				var err error
				if byID, err = a.DB.Items.MediaByID(r.Context(), owner, upscaleIDs); err != nil {
					return err
				}
			}
			out := make([]items.Media, len(listed))
			for i, item := range listed {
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
