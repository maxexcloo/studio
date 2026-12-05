package httpapi

import (
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	d.DisallowUnknownFields()
	if d.Decode(target) != nil || !errors.Is(d.Decode(new(any)), io.EOF) {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return false
	}
	return true
}

func validVerdict(v string) bool { return v == "like" || v == "dislike" || v == "neutral" }

var gallerySorts = []string{"", "newest", "oldest", "liked", "disliked", "random", "variety"}

func allIn[T comparable](values []T, valid func(T) bool) bool {
	for _, v := range values {
		if !valid(v) {
			return false
		}
	}
	return true
}

func (a API) filterValid(f store.GalleryFilter) bool {
	sizes := func(id string) bool {
		return slices.ContainsFunc(store.GallerySizes, func(band struct {
			ID       string
			Min, Max int
		}) bool {
			return band.ID == id
		})
	}
	short := func(v string) bool { return v != "" && len(v) <= 200 }
	_, compare := a.Plugins["compare"]
	return (f.Kind == "" || f.Kind == "image" || f.Kind == "video") &&
		(f.Verdict == "" || validVerdict(f.Verdict)) &&
		(f.Source == "" || f.Source == "generation" || f.Source == "upload" || f.Source == "import" || f.Source == "edit" || f.Source == "frame") &&
		(f.Review == "" || validReview(f.Review)) && len(f.Collection) <= 128 && slices.Contains(gallerySorts, f.Sort) &&
		(f.From == nil || f.Until == nil || *f.From < *f.Until) && len(f.Search) <= 512 && len(f.Set) <= 256 && len(f.Seed) <= 64 &&
		len(f.Models)+len(f.LoRAs)+len(f.Tags) <= 50 && allIn(f.Models, short) && allIn(f.LoRAs, short) && allIn(f.Tags, short) &&
		allIn(f.Sizes, sizes) && allIn(f.Aspects, func(v string) bool { return store.GalleryAspects[v] != "" }) &&
		allIn(f.Origins, func(v string) bool { return v == "chat" || v == "dream" || v == "other" }) &&
		(f.Comparison == "" || (f.Comparison == "compared" || f.Comparison == "standalone") && compare)
}

func (a API) parseGallery(values url.Values) (store.GalleryFilter, error) {
	f := store.GalleryFilter{Kind: values.Get("kind"), Models: values["model"], Verdict: values.Get("verdict"),
		Set: values.Get("set"), Search: values.Get("q"), Sort: values.Get("sort"), Seed: values.Get("seed"),
		Source: values.Get("source"), Review: values.Get("review"), Collection: values.Get("collection"),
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
	for key, out := range map[string]func(bool){"trash": func(b bool) { f.Trash = b }, "has-video": func(b bool) { f.Video = &b },
		"favourite": func(b bool) { f.Favourite = &b }, "viewed": func(b bool) { f.Viewed = &b }, "originals": func(b bool) { f.Originals = b }} {
		if v := values.Get(key); v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				return f, err
			}
			out(b)
		}
	}
	if !a.filterValid(f) {
		return f, errors.New("invalid gallery filter")
	}
	return f, nil
}

// position reads a page cursor: "time.id" for chronological pages, otherwise an offset.
func position(raw string, chronological bool) (*store.GalleryPosition, bool) {
	if raw == "" {
		return nil, true
	}
	if !chronological {
		n, err := strconv.Atoi(raw)
		return &store.GalleryPosition{Offset: n}, err == nil && n > 0
	}
	created, id, ok := strings.Cut(raw, ".")
	date, e1 := strconv.ParseInt(created, 10, 64)
	n, e2 := positive(id)
	return &store.GalleryPosition{Time: date, ID: n}, ok && e1 == nil && e2 == nil
}

func (a API) listMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	f, err := a.parseGallery(query)
	if err != nil || (f.Sort == "random" || f.Sort == "variety") && f.Seed == "" {
		problem(w, http.StatusBadRequest, "Invalid gallery filter; random and variety sorts need a seed")
		return
	}
	if set := r.PathValue("set"); set != "" {
		f.Set = set
	}
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	owner, ok := galleryOwner(w, r, session)
	if !ok {
		return
	}
	result := struct {
		Items      []store.Media `json:"items"`
		NextCursor string        `json:"nextCursor,omitempty"`
		// Pending means Similar's item hasn't been read yet.
		Pending bool `json:"pending,omitempty"`
	}{Items: []store.Media{}}
	if raw := query.Get("similar"); raw != "" {
		source, err := positive(raw)
		strictness := cmp.Or(query.Get("strictness"), "similar")
		if err != nil || gallery.Strictness[strictness] == 0 {
			problem(w, http.StatusBadRequest, "Choose an item and a strictness of close, similar or loose")
			return
		}
		if _, err := a.DB.Media(r.Context(), owner, source); !lookup(w, err) {
			return
		}
		f.IDs, result.Pending, err = a.Gallery.Similar(r.Context(), owner, source, strictness)
		if errors.Is(err, gallery.ErrOff) {
			problem(w, http.StatusConflict, "Similar needs a gallery embedding model")
			return
		}
		if !lookup(w, err) {
			return
		}
		if len(f.IDs) == 0 {
			send(w, http.StatusOK, result)
			return
		}
	}
	chronological := store.ChronologicalSort(f.Sort) && len(f.IDs) == 0
	cursor, ok := position(query.Get("cursor"), chronological)
	if !ok {
		problem(w, http.StatusBadRequest, "Invalid cursor")
		return
	}
	items, err := a.DB.Gallery(r.Context(), owner, f, cursor, limit+1)
	if !lookup(w, err) {
		return
	}
	result.Items = items
	if len(items) > limit {
		last := items[limit-1]
		result.Items = items[:limit]
		if chronological {
			result.NextCursor = strconv.FormatInt(last.CreatedAt, 10) + "." + strconv.FormatInt(last.ID, 10)
		} else {
			offset := 0
			if cursor != nil {
				offset = cursor.Offset
			}
			result.NextCursor = strconv.Itoa(offset + limit)
		}
	}
	send(w, http.StatusOK, result)
}

func (a API) versions(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	if _, err := a.DB.Media(r.Context(), session.Account.ID, n); !lookup(w, err) {
		return
	}
	versions, err := a.DB.Versions(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		send(w, http.StatusOK, versions)
	}
}

func (a API) editMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	var form struct{ Title, Notes *string }
	if !decode(w, r, &form) {
		return
	}
	if (form.Title == nil && form.Notes == nil) || (form.Title != nil && len(*form.Title) > media.MaxTitle) || (form.Notes != nil && len(*form.Notes) > 16<<10) {
		problem(w, http.StatusBadRequest, "Provide a title or notes within their length limits")
		return
	}
	item, err := a.DB.EditMedia(r.Context(), session.Account.ID, n, form.Title, form.Notes)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.updated", item)
		send(w, http.StatusOK, item)
	}
}

func (a API) verdict(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	var value *string
	if r.Method == http.MethodPut {
		var form struct{ Verdict string }
		if !decode(w, r, &form) {
			return
		}
		if !validVerdict(form.Verdict) {
			problem(w, http.StatusBadRequest, "Choose like, dislike or neutral")
			return
		}
		value = &form.Verdict
	}
	item, err := a.DB.Verdict(r.Context(), session.Account.ID, n, value)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.verdict", item)
		send(w, http.StatusOK, item)
	}
}

func (a API) listSets(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	sort := query.Get("sort")
	query.Del("sort")
	f, err := a.parseGallery(query)
	if err != nil || !store.ValidSetSort(sort) {
		problem(w, http.StatusBadRequest, "Invalid set filter")
		return
	}
	f.Sort = sort
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	cursor, ok := position(query.Get("cursor"), false)
	if !ok {
		problem(w, http.StatusBadRequest, "Invalid cursor")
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
	send(w, http.StatusOK, result)
}
