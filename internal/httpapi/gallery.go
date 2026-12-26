package httpapi

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/store"
)

func validVerdict(v string) bool { return v == "star" || v == "hide" || v == "neutral" }

func (a API) filterValid(f store.GalleryFilter) bool {
	_, compare := a.Plugins["compare"]
	return f.Valid(compare)
}

func (a API) parseGallery(ctx context.Context, values url.Values) (store.GalleryFilter, error) {
	f := store.GalleryFilter{Kind: values.Get("kind"), Models: values["model"], Families: values["family"], Verdict: values.Get("verdict"),
		Search: values.Get("q"), Sort: values.Get("sort"), Seed: values.Get("seed"),
		OriginRef: values.Get("origin-ref"), OriginRefPrefix: values.Get("origin-ref-prefix"), Review: values.Get("review"), Collection: values.Get("collection"),
		LoRAs: values["lora"], Tags: values["tag"], Sizes: values["size"], Aspects: values["aspect"], Origins: values["origin"],
		Comparison: values.Get("comparison")}
	for key, out := range map[string]*int64{"comparison-id": &f.ComparisonID, "set": &f.Set} {
		if v := values.Get(key); v != "" {
			n, err := positive(v)
			if err != nil {
				return f, err
			}
			*out = n
		}
	}
	for key, out := range map[string]**int64{"from": &f.From, "until": &f.Until} {
		if v := values.Get(key); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil {
				t, err := time.Parse(time.RFC3339, v)
				if err != nil {
					t, err = time.Parse(time.DateOnly, v)
				}
				if err != nil {
					return f, err
				}
				n = t.UnixMilli()
			}
			*out = &n
		}
	}
	for key, out := range map[string]**float64{"min-duration": &f.MinDuration, "max-duration": &f.MaxDuration} {
		if v := values.Get(key); v != "" {
			n, err := strconv.ParseFloat(v, 64)
			if err != nil {
				return f, err
			}
			*out = &n
		}
	}
	for key, out := range map[string]func(bool){"has-video": func(b bool) { f.Video = &b },
		"viewed": func(b bool) { f.Viewed = &b }, "originals": func(b bool) { f.Originals = b },
		"imported": func(b bool) { f.Imported = b }, "uploads": func(b bool) { f.Uploads = b },
		"upscales": func(b bool) { f.Upscales = b }, "folded": func(b bool) { f.Folded = b },
		"chats": func(b bool) { f.Chats = b }, "comparisons": func(b bool) { f.Comparisons = b }} {
		if v := values.Get(key); v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				return f, err
			}
			out(b)
		}
	}
	if !a.filterValid(f) {
		return f, errors.New("Invalid gallery filter")
	}
	if len(f.Families) > 0 {
		library.LoadModelFamilies(ctx, a.Radiance, a.DB).Apply(&f)
	}
	return f, nil
}

// galleryQuery reads a listing's filter from its query, answering a bad one itself; empty is true
// when similar finds nothing alike, which lists nothing rather than everything, and pending when
// that is because its item has no vector yet.
func (a API) galleryQuery(w http.ResponseWriter, ctx context.Context, owner int64, query url.Values) (f store.GalleryFilter, empty, pending, ok bool) {
	f, err := a.parseGallery(ctx, query)
	if err != nil || f.Sort == "shuffle" && f.Seed == "" {
		plugin.Problem(w, http.StatusBadRequest, "Invalid gallery filter; shuffle sort needs a seed")
		return f, false, false, false
	}
	// Each id keeps that item, in the order given, such as the media a comparison shows.
	for _, raw := range query["id"] {
		id, err := positive(raw)
		if err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid item ID")
			return f, false, false, false
		}
		f.IDs = append(f.IDs, id)
	}
	// Similar's ranking narrows the gallery, so only IDs asked for by name are chosen.
	f.Chosen = len(f.IDs) > 0
	// similar lists the items that look most like that one, closest first, within the filter.
	if v := query.Get("similar"); v != "" {
		id, err := positive(v)
		if err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid item ID")
			return f, false, false, false
		}
		if _, err := a.DB.Media(ctx, owner, id); !lookup(w, err) {
			return f, false, false, false
		}
		strictness := cmp.Or(query.Get("strictness"), "similar")
		if gallery.Strictness[strictness] == 0 {
			plugin.Problem(w, http.StatusBadRequest, "Choose a strictness of close, similar or loose")
			return f, false, false, false
		}
		f.IDs, pending, err = a.Gallery.Similar(ctx, owner, id, strictness)
		if errors.Is(err, gallery.ErrOff) {
			plugin.Problem(w, http.StatusConflict, "Similar needs a gallery embedding model")
			return f, false, false, false
		}
		if !lookup(w, err) {
			return f, false, false, false
		}
		if len(f.IDs) == 0 {
			return f, true, pending, true
		}
	}
	return f, false, false, true
}

func (a API) listMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	owner := session.Account.ID
	f, empty, pending, ok := a.galleryQuery(w, r.Context(), owner, query)
	if !ok {
		return
	}
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	result := struct {
		Items []store.Media `json:"items"`
		// IDs answers ids=true: every match's ID, in no order, without the items.
		IDs        []int64 `json:"ids,omitempty"`
		NextCursor string  `json:"nextCursor,omitempty"`
		// Pending means similar's item has no vector yet, so nothing is listed for now.
		Pending bool `json:"pending,omitempty"`
	}{Items: []store.Media{}, Pending: pending}
	if empty {
		plugin.JSON(w, http.StatusOK, result)
		return
	}
	if query.Get("ids") == "true" {
		var err error
		result.IDs, err = a.DB.GalleryIDs(r.Context(), owner, f)
		if lookup(w, err) {
			plugin.JSON(w, http.StatusOK, result)
		}
		return
	}
	chronological := store.ChronologicalSort(f.Sort) && len(f.IDs) == 0
	cursor, ok := store.ParseGalleryCursor(query.Get("cursor"), chronological)
	if !ok {
		plugin.Problem(w, http.StatusBadRequest, "Invalid cursor")
		return
	}
	items, err := a.DB.Gallery(r.Context(), owner, f, cursor, limit+1)
	if !lookup(w, err) {
		return
	}
	result.Items = items
	if len(items) > limit {
		result.Items = items[:limit]
		result.NextCursor = store.NextGalleryCursor(items[limit-1], cursor, limit, chronological)
	}
	plugin.JSON(w, http.StatusOK, result)
}

func (a API) versions(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	if _, err := a.DB.Media(r.Context(), session.Account.ID, n); !lookup(w, err) {
		return
	}
	versions, err := a.DB.Versions(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, versions)
	}
}

// upscales lists an item's upscaled copies, newest first, each upscaler named as its card would be.
func (a API) upscales(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	upscales, err := a.DB.Upscales(r.Context(), session.Account.ID, n)
	if !lookup(w, err) {
		return
	}
	if len(upscales) > 0 {
		nameOf := radiance.ModelNamer(r.Context(), a.DB)
		for i, u := range upscales {
			if u.ModelName == "" && u.Model != "" {
				upscales[i].ModelName = nameOf(u.Model)
			}
		}
	}
	plugin.JSON(w, http.StatusOK, upscales)
}

func (a API) derived(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	derived, err := a.DB.Derived(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, derived)
	}
}

func (a API) editMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var form struct{ Title, Notes *string }
	if !plugin.Decode(w, r, &form) {
		return
	}
	if err := store.CheckDetails(form.Title, form.Notes); err != nil {
		plugin.Problem(w, http.StatusBadRequest, err.Error())
		return
	}
	item, err := a.DB.EditMedia(r.Context(), session.Account.ID, n, form.Title, form.Notes)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.updated", item)
		plugin.JSON(w, http.StatusOK, item)
	}
}

// showUpscale shows one of an item's upscaled copies in its place, or the original without one.
func (a API) showUpscale(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var form struct {
		UpscaleID *int64 `json:"upscaleId"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	item, err := a.DB.ShowUpscale(r.Context(), session.Account.ID, n, form.UpscaleID)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.updated", item)
		plugin.JSON(w, http.StatusOK, item)
	}
}

func (a API) verdict(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var value *string
	if r.Method == http.MethodPut {
		var form struct {
			Verdict string `json:"verdict"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		if !validVerdict(form.Verdict) {
			plugin.Problem(w, http.StatusBadRequest, "Choose star, hide or neutral")
			return
		}
		value = &form.Verdict
	}
	item, err := a.DB.Verdict(r.Context(), session.Account.ID, n, value)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.verdict", item)
		plugin.JSON(w, http.StatusOK, item)
	}
}

// report records what is wrong with an item, which Taste and Dream read as a signal.
func (a API) report(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var form struct {
		Issue string `json:"issue"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	issue, err := store.CleanIssue(form.Issue)
	if err != nil {
		plugin.Problem(w, http.StatusBadRequest, err.Error())
		return
	}
	item, err := a.DB.ReportMedia(r.Context(), session.Account.ID, n, issue)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.marked", item)
		plugin.JSON(w, http.StatusOK, item)
	}
}

func (a API) listSets(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	sort := query.Get("sort")
	query.Del("sort")
	f, err := a.parseGallery(r.Context(), query)
	if err != nil || !store.ValidSetSort(sort) {
		plugin.Problem(w, http.StatusBadRequest, "Invalid set filter")
		return
	}
	f.Sort = sort
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	cursor, ok := store.ParseGalleryCursor(query.Get("cursor"), false)
	if !ok {
		plugin.Problem(w, http.StatusBadRequest, "Invalid cursor")
		return
	}
	offset := 0
	if cursor != nil {
		offset = cursor.Offset
	}
	items, err := a.DB.Sets(r.Context(), session.Account.ID, f, offset, limit+1)
	if !lookup(w, err) {
		return
	}
	result := struct {
		Items      []store.GallerySet `json:"items"`
		NextCursor string             `json:"nextCursor,omitempty"`
	}{Items: items}
	if len(items) > limit {
		result.Items = items[:limit]
		result.NextCursor = strconv.Itoa(offset + limit)
	}
	plugin.JSON(w, http.StatusOK, result)
}

func (a API) updateSet(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Title  *string
		Notes  *string
		Pinned *bool
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.Title != nil {
		*form.Title = strings.TrimSpace(*form.Title)
		if len(*form.Title) > store.MaxTitle {
			plugin.Problem(w, http.StatusBadRequest, "Keep the set title within its length limit")
			return
		}
	}
	if form.Notes != nil {
		*form.Notes = strings.TrimSpace(*form.Notes)
		if len(*form.Notes) > store.MaxNotes {
			plugin.Problem(w, http.StatusBadRequest, "Keep the set notes within their length limit")
			return
		}
	}
	set, ok := plugin.PathID(w, r, "set", "set")
	if !ok {
		return
	}
	filter := store.GalleryFilter{Set: set}
	err := a.DB.UpdateSet(r.Context(), session.Account.ID, set, form.Title, form.Notes, form.Pinned)
	var found []store.GallerySet
	if err == nil {
		found, err = a.DB.Sets(r.Context(), session.Account.ID, filter, 0, 1)
	}
	if err == nil && len(found) == 0 {
		err = sql.ErrNoRows
	}
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "set.updated", found[0])
		plugin.JSON(w, http.StatusOK, found[0])
	}
}
