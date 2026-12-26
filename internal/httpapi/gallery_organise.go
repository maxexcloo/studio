package httpapi

import (
	"cmp"
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func validReview(state string) bool {
	return state == "pending" || state == "reviewed"
}

func (a API) timeline(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	filter, err := a.parseGallery(r.Context(), query)
	zone, zoneErr := time.LoadLocation(cmp.Or(query.Get("timeZone"), "UTC"))
	period := cmp.Or(query.Get("period"), "day")
	if err != nil || zoneErr != nil || !store.ValidPeriod(period) || !store.ChronologicalSort(filter.Sort) {
		plugin.Problem(w, 400, "Choose a gallery filter sorted by date, a time zone and a day, month or year period")
		return
	}
	owner := session.Account.ID
	buckets, err := a.DB.Timeline(r.Context(), owner, filter, zone, period)
	if lookup(w, err) {
		plugin.JSON(w, 200, buckets)
	}
}

func (a API) pageCounts(w http.ResponseWriter, r *http.Request, session auth.Session) {
	kind := r.URL.Query().Get("kind")
	if kind != "image" && kind != "video" && kind != "audio" {
		plugin.Problem(w, 400, "Choose image, video or audio")
		return
	}
	counts, err := a.DB.CountPages(r.Context(), session.Account.ID, kind)
	if lookup(w, err) {
		plugin.JSON(w, 200, counts)
	}
}

func (a API) facets(w http.ResponseWriter, r *http.Request, session auth.Session) {
	filter, err := a.parseGallery(r.Context(), r.URL.Query())
	if err != nil {
		plugin.Problem(w, 400, "Invalid gallery filter")
		return
	}
	owner := session.Account.ID
	facets, err := a.DB.Facets(r.Context(), owner, filter)
	if !lookup(w, err) {
		return
	}
	familySource := facets.Models
	if len(filter.Families) > 0 {
		without := filter
		without.Families, without.FamilyModels, without.FamilyPrefixes = nil, nil, nil
		if wider, wErr := a.DB.Facets(r.Context(), owner, without); wErr == nil {
			familySource = wider.Models
		}
	}
	facets.Families = familyFacets(familySource, library.LoadModelFamilies(r.Context(), a.Radiance, a.DB))
	// A model no record names, as one since gone, reads as words rather than as its ID or file name,
	// each model of a value the old app stored several in by its own name.
	facets.Models = slices.Clone(facets.Models)
	if len(facets.Models) > 0 {
		nameOf := radiance.ModelNamer(r.Context(), a.DB)
		for i, v := range facets.Models {
			if v.Label == v.Value {
				parts := strings.Split(v.Value, ", ")
				for j, part := range parts {
					parts[j] = nameOf(part)
				}
				facets.Models[i].Label = strings.Join(parts, ", ")
			}
		}
	}
	plugin.JSON(w, 200, facets)
}

func familyFacets(models []store.FacetValue, families library.ModelFamilies) []store.FacetValue {
	counts := map[string]int{}
	for _, m := range models {
		if fam := families.Family(m.Value); fam != "" {
			counts[fam] += m.Count
		}
	}
	out := make([]store.FacetValue, 0, len(counts))
	for fam, n := range counts {
		out = append(out, store.FacetValue{Value: fam, Count: n, Label: families.Label(fam)})
	}
	slices.SortFunc(out, func(a, b store.FacetValue) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
	})
	return out
}

// tags finds the tags a search names among the items a filter keeps, most used first.
func (a API) tags(w http.ResponseWriter, r *http.Request, session auth.Session) {
	filter, err := a.parseGallery(r.Context(), r.URL.Query())
	if err != nil {
		plugin.Problem(w, 400, "Invalid gallery filter")
		return
	}
	tags, err := a.DB.Tags(r.Context(), session.Account.ID, filter, r.URL.Query().Get("search"))
	if lookup(w, err) {
		plugin.JSON(w, 200, tags)
	}
}

// descriptions reports or starts the administrator's pass over gallery captions and vectors.
func (a API) descriptions(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	if !a.Gallery.Configured() {
		plugin.Problem(w, 409, "Gallery descriptions need a vision or embedding model")
		return
	}
	read := a.Gallery.Status
	if r.Method == http.MethodPost {
		read = a.Gallery.CatchUp
	}
	status, err := read(r.Context())
	if lookup(w, err) {
		plugin.JSON(w, 200, status)
	}
}

// assistantStatus is whether anyone is here and the model Studio's background work uses now.
func (a API) assistantStatus(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	status := radiance.AssistantStatus{}
	if a.Assistant != nil {
		status = a.Assistant.Status(r.Context())
	}
	plugin.JSON(w, 200, status)
}

func (a API) markMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var marks store.MediaMarks
	if !plugin.Decode(w, r, &marks) {
		return
	}
	if marks.Review != nil && !validReview(*marks.Review) {
		plugin.Problem(w, 400, "Supply a valid review state")
		return
	}
	m, err := a.DB.MarkMedia(r.Context(), session.Account.ID, n, marks)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.marked", m)
		plugin.JSON(w, 200, m)
	}
}

type mediaSelection struct {
	IDs []int64 `json:"ids,omitempty"`
	// Query, a gallery listing's query string, selects every item it matches up to UpTo (when set),
	// less those in Except, such as after Select All reached past the 100 IDs a request may name.
	Query  string  `json:"query,omitempty"`
	Except []int64 `json:"except,omitempty"`
	UpTo   int64   `json:"upTo,omitempty"`
}

// selected gives the selection's IDs, answering a bad selection itself; allowEmpty permits a
// query selection that matches nothing.
func (a API) selected(w http.ResponseWriter, r *http.Request, owner int64, s mediaSelection, allowEmpty bool) ([]int64, bool) {
	if s.Query == "" {
		if !store.ValidSelection(s.IDs) {
			plugin.Problem(w, 400, "Choose up to 100 unique media IDs")
			return nil, false
		}
		return s.IDs, true
	}
	query, err := url.ParseQuery(s.Query)
	if err != nil {
		plugin.Problem(w, 400, "Invalid gallery filter")
		return nil, false
	}
	f, empty, _, ok := a.galleryQuery(w, r.Context(), owner, query)
	if !ok {
		return nil, false
	}
	var ids []int64
	if !empty {
		if ids, err = a.DB.GalleryIDs(r.Context(), owner, f); !lookup(w, err) {
			return nil, false
		}
	}
	ids = slices.DeleteFunc(ids, func(id int64) bool {
		return s.UpTo > 0 && id > s.UpTo || slices.Contains(s.Except, id)
	})
	if len(ids) == 0 && !allowEmpty {
		plugin.Problem(w, 400, "Nothing matches the selection")
		return nil, false
	}
	return ids, true
}

type bulkResult struct {
	ID    int64  `json:"id"`
	Error string `json:"error,omitempty"`
}

func (a API) bulkMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		mediaSelection
		Action string `json:"action"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if !slices.Contains([]string{"delete", "star", "hide", "neutral", "reference", "viewed"}, form.Action) {
		plugin.Problem(w, 400, "Choose a bulk action")
		return
	}
	ctx, account := r.Context(), session.Account.ID
	ids, ok := a.selected(w, r, account, form.mediaSelection, form.Action == "viewed")
	if !ok {
		return
	}
	if form.Action == "viewed" {
		updated, err := a.DB.MarkViewed(ctx, account, ids)
		if !lookup(w, err) {
			return
		}
		if len(updated) > 0 {
			a.Events.Publish(account, "gallery.viewed", struct {
				IDs []int64 `json:"ids"`
			}{IDs: updated})
		}
		done := make(map[int64]bool, len(updated))
		for _, id := range updated {
			done[id] = true
		}
		results := make([]bulkResult, 0, len(ids))
		for _, id := range ids {
			item := bulkResult{ID: id}
			if !done[id] {
				item.Error = "Item not found"
			}
			results = append(results, item)
		}
		plugin.JSON(w, 200, results)
		return
	}
	results := make([]bulkResult, 0, len(ids))
	for _, id := range ids {
		item := bulkResult{ID: id}
		var err error
		switch form.Action {
		case "delete":
			err = a.Media.Delete(ctx, account, id)
		case "star", "hide", "neutral":
			var m store.Media
			if m, err = a.DB.Verdict(ctx, account, id, &form.Action); err == nil {
				a.Events.Publish(account, "media.verdict", m)
			}
		case "reference":
			var m store.Media
			if m, err = a.DB.AddReference(ctx, account, id); err == nil {
				a.Events.Publish(account, "reference.saved", m)
			} else if errors.Is(err, store.ErrNotImage) {
				item.Error = "Choose an image as a reference"
			}
		}
		switch {
		case item.Error != "":
		case errors.Is(err, sql.ErrNoRows):
			item.Error = "Item not found"
		case err != nil:
			item.Error = "Studio could not update this item"
		}
		results = append(results, item)
	}
	plugin.JSON(w, 200, results)
}

func (a API) collections(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	key := r.PathValue("collection")
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		rows, err := a.DB.Collections(ctx, account)
		if lookup(w, err) {
			plugin.JSON(w, 200, rows)
		}
	case "DELETE":
		if lookup(w, a.DB.DeleteCollection(ctx, account, key)) {
			a.Events.Publish(account, "gallery.collection.deleted", map[string]string{"id": key})
			w.WriteHeader(204)
		}
	default:
		var form struct {
			Name     string   `json:"name"`
			MediaIDs *[]int64 `json:"mediaIds,omitempty"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		form.Name = strings.TrimSpace(form.Name)
		if form.Name == "" || len(form.Name) > 120 || len(key) > 128 ||
			form.MediaIDs != nil && len(*form.MediaIDs) > 0 && !store.ValidSelection(*form.MediaIDs) {
			plugin.Problem(w, 400, "Provide a collection name and up to 100 unique media IDs")
			return
		}
		if key == "" {
			key = rand.Text()
		}
		row, err := a.DB.SaveCollection(ctx, account, store.Collection{ID: key, Name: form.Name}, form.MediaIDs)
		if lookup(w, err) {
			a.Events.Publish(account, "gallery.collection.saved", row)
			plugin.JSON(w, 200, row)
		}
	}
}

func (a API) collectionMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form mediaSelection
	if !plugin.Decode(w, r, &form) {
		return
	}
	account := session.Account.ID
	ids, ok := a.selected(w, r, account, form, false)
	if !ok {
		return
	}
	row, err := a.DB.ChangeCollectionMedia(r.Context(), account, r.PathValue("collection"), ids, r.Method == "POST")
	if lookup(w, err) {
		a.Events.Publish(account, "gallery.collection.saved", row)
		plugin.JSON(w, 200, row)
	}
}
