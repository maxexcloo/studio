package httpapi

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/plugin"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/store"
)

func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	d.DisallowUnknownFields()
	if d.Decode(target) != nil || !errors.Is(d.Decode(new(any)), io.EOF) {
		plugin.Problem(w, http.StatusBadRequest, "Invalid JSON request")
		return false
	}
	return true
}

func validVerdict(v string) bool { return v == "like" || v == "dislike" || v == "neutral" }

func (a API) filterValid(f store.GalleryFilter) bool {
	_, compare := a.Plugins["compare"]
	return f.Valid(compare)
}

func (a API) parseGallery(values url.Values) (store.GalleryFilter, error) {
	f := store.GalleryFilter{Kind: values.Get("kind"), Models: values["model"], Verdict: values.Get("verdict"),
		Set: values.Get("set"), Search: values.Get("q"), Sort: values.Get("sort"), Seed: values.Get("seed"),
		OriginRef: values.Get("origin-ref"), Review: values.Get("review"), Collection: values.Get("collection"),
		LoRAs: values["lora"], Tags: values["tag"], Sizes: values["size"], Aspects: values["aspect"], Origins: values["origin"],
		Comparison: values.Get("comparison")}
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
	for key, out := range map[string]func(bool){"trash": func(b bool) { f.Trash = b }, "has-video": func(b bool) { f.Video = &b },
		"favourite": func(b bool) { f.Favourite = &b }, "viewed": func(b bool) { f.Viewed = &b }, "originals": func(b bool) { f.Originals = b },
		"exclude-disliked": func(b bool) { f.ExcludeDisliked = b }} {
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
	return f, nil
}

// position reads a page cursor: "time.id" for chronological pages, otherwise an offset.
func (a API) listMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	f, err := a.parseGallery(query)
	if err != nil || (f.Sort == "random" || f.Sort == "variety") && f.Seed == "" {
		plugin.Problem(w, http.StatusBadRequest, "Invalid gallery filter; random and variety sorts need a seed")
		return
	}
	if set := r.PathValue("set"); set != "" {
		f.Set = set
	}
	// Each id keeps that item, in the order given, such as the media a comparison shows.
	for _, raw := range query["id"] {
		id, err := positive(raw)
		if err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid item ID")
			return
		}
		f.IDs = append(f.IDs, id)
	}
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	owner := session.Account.ID
	result := struct {
		Items []store.Media `json:"items"`
		// IDs answers ids=true: every match's ID, in no order, without the items.
		IDs        []int64 `json:"ids,omitempty"`
		NextCursor string  `json:"nextCursor,omitempty"`
		// Pending means Similar's item hasn't been read yet.
		Pending bool `json:"pending,omitempty"`
	}{Items: []store.Media{}}
	if raw := query.Get("similar"); raw != "" {
		source, err := positive(raw)
		strictness := cmp.Or(query.Get("strictness"), "similar")
		if err != nil || gallery.Strictness[strictness] == 0 {
			plugin.Problem(w, http.StatusBadRequest, "Choose an item and a strictness of close, similar or loose")
			return
		}
		if _, err := a.DB.Media(r.Context(), owner, source); !lookup(w, err) {
			return
		}
		f.IDs, result.Pending, err = a.Gallery.Similar(r.Context(), owner, source, strictness)
		if errors.Is(err, gallery.ErrOff) {
			plugin.Problem(w, http.StatusConflict, "Similar needs a gallery embedding model")
			return
		}
		if !lookup(w, err) {
			return
		}
		if len(f.IDs) == 0 {
			plugin.JSON(w, http.StatusOK, result)
			return
		}
	}
	if query.Get("ids") == "true" {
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

func (a API) verdict(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var value *string
	var issue string
	if r.Method == http.MethodPut {
		// Issue gives a dislike its reason, which Taste and Dream read as a signal.
		var form struct {
			Verdict string `json:"verdict"`
			Issue   string `json:"issue,omitempty"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		if !validVerdict(form.Verdict) || (form.Issue != "" && form.Verdict != "dislike") {
			plugin.Problem(w, http.StatusBadRequest, "Choose like, dislike or neutral, with an issue only for dislike")
			return
		}
		if form.Issue != "" {
			var err error
			if issue, err = store.CleanIssue(form.Issue); err != nil {
				plugin.Problem(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		value = &form.Verdict
	}
	var item store.Media
	var err error
	if issue != "" {
		item, err = a.DB.ReportMedia(r.Context(), session.Account.ID, n, issue)
	} else {
		item, err = a.DB.Verdict(r.Context(), session.Account.ID, n, value)
	}
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.verdict", item)
		if issue != "" {
			a.Events.Publish(session.Account.ID, "media.marked", item)
		}
		plugin.JSON(w, http.StatusOK, item)
	}
}

func (a API) listSets(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	sort := query.Get("sort")
	query.Del("sort")
	f, err := a.parseGallery(query)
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

func (a API) titleSet(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct{ Title string }
	if !plugin.Decode(w, r, &form) {
		return
	}
	title := strings.TrimSpace(form.Title)
	if len(title) > store.MaxTitle {
		plugin.Problem(w, http.StatusBadRequest, "Keep the set title within its length limit")
		return
	}
	filter := store.GalleryFilter{Set: r.PathValue("set")}
	found, err := a.DB.Sets(r.Context(), session.Account.ID, filter, 0, 1)
	if err == nil && len(found) == 0 {
		err = sql.ErrNoRows
	}
	if err == nil {
		err = a.DB.TitleSet(r.Context(), session.Account.ID, filter.Set, title)
	}
	if err == nil {
		found, err = a.DB.Sets(r.Context(), session.Account.ID, filter, 0, 1)
	}
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "set.updated", found[0])
		plugin.JSON(w, http.StatusOK, found[0])
	}
}
