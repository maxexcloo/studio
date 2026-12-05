package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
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

func filterValid(f store.GalleryFilter) bool {
	return (f.Kind == "" || f.Kind == "image" || f.Kind == "video") &&
		(f.Verdict == "" || validVerdict(f.Verdict)) &&
		(f.Source == "" || f.Source == "generation" || f.Source == "upload" || f.Source == "import" || f.Source == "edit" || f.Source == "frame") &&
		(f.Review == "" || validReview(f.Review)) && len(f.Collection) <= 128 &&
		(f.Sort == "" || f.Sort == "newest" || f.Sort == "oldest") &&
		(f.From == nil || f.Until == nil || *f.From < *f.Until) && len(f.Models) <= 50 && len(f.Search) <= 512 && len(f.Set) <= 256
}

func parseGallery(values url.Values) (store.GalleryFilter, error) {
	f := store.GalleryFilter{Kind: values.Get("kind"), Models: values["model"], Verdict: values.Get("verdict"),
		Set: values.Get("set"), Search: values.Get("q"), Sort: values.Get("sort"),
		Source: values.Get("source"), Review: values.Get("review"), Collection: values.Get("collection")}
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
		"favourite": func(b bool) { f.Favourite = &b }, "viewed": func(b bool) { f.Viewed = &b }} {
		if v := values.Get(key); v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				return f, err
			}
			out(b)
		}
	}
	if !filterValid(f) {
		return f, errors.New("invalid gallery filter")
	}
	return f, nil
}

func (a API) listMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	f, err := parseGallery(r.URL.Query())
	if err != nil {
		problem(w, http.StatusBadRequest, "Invalid gallery filter")
		return
	}
	if set := r.PathValue("set"); set != "" {
		f.Set = set
	}
	var cursor *store.GalleryPosition
	if raw := r.URL.Query().Get("cursor"); raw != "" {
		created, id, ok := strings.Cut(raw, ".")
		date, e1 := strconv.ParseInt(created, 10, 64)
		n, e2 := positive(id)
		if !ok || e1 != nil || e2 != nil {
			problem(w, http.StatusBadRequest, "Invalid cursor")
			return
		}
		cursor = &store.GalleryPosition{Time: date, ID: n}
	}
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	owner, ok := galleryOwner(w, r, session)
	if !ok {
		return
	}
	items, err := a.DB.Gallery(r.Context(), owner, f, cursor, limit+1)
	if !lookup(w, err) {
		return
	}
	result := struct {
		Items      []store.Media `json:"items"`
		NextCursor string        `json:"nextCursor,omitempty"`
	}{Items: items}
	if len(items) > limit {
		last := items[limit-1]
		result.Items = items[:limit]
		result.NextCursor = strconv.FormatInt(last.CreatedAt, 10) + "." + strconv.FormatInt(last.ID, 10)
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
	limit, ok := pageLimit(w, r)
	if !ok {
		return
	}
	items, err := a.DB.Sets(r.Context(), session.Account.ID, r.URL.Query().Get("cursor"), limit+1)
	if !lookup(w, err) {
		return
	}
	result := struct {
		Items      []store.GallerySet `json:"items"`
		NextCursor string             `json:"nextCursor,omitempty"`
	}{Items: items}
	if len(items) > limit {
		result.Items = items[:limit]
		result.NextCursor = items[limit-1].ID
	}
	send(w, http.StatusOK, result)
}
