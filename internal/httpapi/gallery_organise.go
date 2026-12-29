package httpapi

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func validReview(state string) bool {
	return state == "pending" || state == "reviewed"
}

type timelineQuery struct {
	filterQuery
	Period   string `json:"-" query:"period"`
	TimeZone string `json:"-" query:"timeZone"`
}

func (a API) timeline(ctx context.Context, account store.Account, in timelineQuery) ([]store.GalleryPeriod, error) {
	filter, err := a.parseGallery(ctx, account.ID, in.filterQuery)
	zone, zoneErr := time.LoadLocation(cmp.Or(in.TimeZone, "UTC"))
	period := cmp.Or(in.Period, "day")
	if err != nil || zoneErr != nil || !store.ValidPeriod(period) || !store.ChronologicalSort(filter.Sort) {
		return nil, plugin.ToolError{Message: "Choose a gallery filter sorted by date, a time zone and a day, month or year period"}
	}
	buckets, err := a.DB.Timeline(ctx, account.ID, filter, zone, period)
	return buckets, itemError(err)
}

type kindQuery struct {
	Kind string `json:"-" query:"kind"`
}

func (a API) pageCounts(ctx context.Context, account store.Account, in kindQuery) (store.GalleryCounts, error) {
	if in.Kind != "image" && in.Kind != "video" && in.Kind != "audio" {
		return store.GalleryCounts{}, plugin.ToolError{Message: "Choose image, video or audio"}
	}
	counts, err := a.DB.CountPages(ctx, account.ID, in.Kind)
	if err == nil {
		counts.Best, err = a.Gallery.RanksBest(ctx, account.ID)
	}
	return counts, itemError(err)
}

func (a API) facets(ctx context.Context, account store.Account, in filterQuery) (store.GalleryFacets, error) {
	filter, err := a.parseGallery(ctx, account.ID, in)
	if err != nil {
		return store.GalleryFacets{}, plugin.ToolError{Message: "Invalid gallery filter"}
	}
	facets, err := a.DB.Facets(ctx, account.ID, filter)
	if err != nil {
		return store.GalleryFacets{}, itemError(err)
	}
	familySource := facets.Models
	if len(filter.Families) > 0 {
		without := filter
		without.Families, without.FamilyModels, without.FamilyPrefixes = nil, nil, nil
		if wider, wErr := a.DB.Facets(ctx, account.ID, without); wErr == nil {
			familySource = wider.Models
		}
	}
	facets.Families = familyFacets(familySource, library.LoadModelFamilies(ctx, a.Radiance, a.DB), filter.Families)
	// A model no record names, as one since gone, reads as words rather than as its ID or file name,
	// each model of a value the old app stored several in by its own name.
	facets.Models = slices.Clone(facets.Models)
	if len(facets.Models) > 0 {
		nameOf := radiance.ModelNamer(ctx, a.DB)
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
	return facets, nil
}

// familyFacets counts the models' families, those that read the same as one, by a chosen key where
// one is.
func familyFacets(models []store.FacetValue, families library.ModelFamilies, chosen []string) []store.FacetValue {
	counts := map[string]int{}
	for _, m := range models {
		if fam := families.Family(m.Value); fam != "" {
			counts[fam] += m.Count
		}
	}
	byLabel := map[string]int{}
	for fam, n := range counts {
		byLabel[families.Label(fam)] += n
	}
	out := make([]store.FacetValue, 0, len(byLabel))
	for _, fam := range families.Distinct(slices.Sorted(maps.Keys(counts)), chosen) {
		label := families.Label(fam)
		out = append(out, store.FacetValue{Value: fam, Count: byLabel[label], Label: label})
	}
	slices.SortFunc(out, func(a, b store.FacetValue) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
	})
	return out
}

type tagQuery struct {
	filterQuery
	Search string `json:"-" query:"search"`
}

// tags finds the tags a search names among the items a filter keeps, most used first.
func (a API) tags(ctx context.Context, account store.Account, in tagQuery) ([]store.FacetValue, error) {
	filter, err := a.parseGallery(ctx, account.ID, in.filterQuery)
	if err != nil {
		return nil, plugin.ToolError{Message: "Invalid gallery filter"}
	}
	tags, err := a.DB.Tags(ctx, account.ID, filter, in.Search)
	return tags, itemError(err)
}

// descriptions reports the administrator's pass over gallery captions and vectors.
func (a API) descriptions(ctx context.Context, account store.Account, _ plugin.None) (gallery.Status, error) {
	return a.describing(ctx, account, a.Gallery.Status)
}

// describe starts that pass.
func (a API) describe(ctx context.Context, account store.Account, _ plugin.None) (gallery.Status, error) {
	return a.describing(ctx, account, a.Gallery.CatchUp)
}

func (a API) describing(ctx context.Context, account store.Account, read func(context.Context) (gallery.Status, error)) (gallery.Status, error) {
	if err := administrators(account); err != nil {
		return gallery.Status{}, err
	}
	if !a.Gallery.Configured() {
		return gallery.Status{}, plugin.ConflictError("Gallery descriptions need a vision or embedding model")
	}
	status, err := read(ctx)
	return status, itemError(err)
}

// assistantStatus is whether anyone is here and the model Studio's background work uses now.
func (a API) assistantStatus(ctx context.Context, account store.Account, _ plugin.None) (radiance.AssistantStatus, error) {
	if err := administrators(account); err != nil || a.Assistant == nil {
		return radiance.AssistantStatus{}, err
	}
	return a.Assistant.Status(radiance.WithAccount(ctx, account)), nil
}

type marksForm struct {
	mediaID
	store.MediaMarks
}

func (a API) markMedia(ctx context.Context, account store.Account, in marksForm) (store.Media, error) {
	if in.Review != nil && !validReview(*in.Review) {
		return store.Media{}, plugin.ToolError{Message: "Supply a valid review state"}
	}
	item, err := a.DB.MarkMedia(ctx, account.ID, in.ID, in.MediaMarks)
	if err == nil {
		store.MediaMarked.Publish(a.Events.Publish, account.ID, item)
	}
	return item, itemError(err)
}

type mediaSelection struct {
	IDs []int64 `json:"ids,omitempty"`
	// Query, a gallery listing's query string, selects every item it matches up to UpTo (when set),
	// less those in Except, such as after Select All reached past the 100 IDs a request may name.
	Query  string  `json:"query,omitempty"`
	Except []int64 `json:"except,omitempty"`
	UpTo   int64   `json:"upTo,omitempty"`
}

// selected gives the selection's IDs; allowEmpty permits a query selection that matches nothing.
func (a API) selected(ctx context.Context, owner int64, s mediaSelection, allowEmpty bool) ([]int64, error) {
	if s.Query == "" {
		if !store.ValidSelection(s.IDs) {
			return nil, plugin.ToolError{Message: "Choose up to 100 unique media IDs"}
		}
		return s.IDs, nil
	}
	query, err := url.ParseQuery(s.Query)
	if err != nil {
		return nil, plugin.ToolError{Message: "Invalid gallery filter"}
	}
	f, empty, _, err := a.listing(ctx, owner, mediaQueryOf(query))
	if err != nil {
		return nil, err
	}
	var ids []int64
	if !empty {
		if ids, err = a.DB.GalleryIDs(ctx, owner, f); err != nil {
			return nil, itemError(err)
		}
	}
	ids = slices.DeleteFunc(ids, func(id int64) bool {
		return s.UpTo > 0 && id > s.UpTo || slices.Contains(s.Except, id)
	})
	if len(ids) == 0 && !allowEmpty {
		return nil, plugin.ToolError{Message: "Nothing matches the selection"}
	}
	return ids, nil
}

type bulkForm struct {
	mediaSelection
	Action string `json:"action"`
}

type bulkResult struct {
	ID    int64  `json:"id"`
	Error string `json:"error,omitempty"`
	// Was is the verdict a rated item had, which Undo gives back.
	Was string `json:"was,omitempty"`
}

func (a API) bulkMedia(ctx context.Context, account store.Account, in bulkForm) ([]bulkResult, error) {
	if !slices.Contains([]string{"delete", "star", "hide", "neutral", "reference", "unviewed", "viewed"}, in.Action) {
		return nil, plugin.ToolError{Message: "Choose a bulk action"}
	}
	marks := in.Action == "viewed" || in.Action == "unviewed"
	ids, err := a.selected(ctx, account.ID, in.mediaSelection, marks)
	if err != nil {
		return nil, err
	}
	results := make([]bulkResult, 0, len(ids))
	if marks {
		viewed := in.Action == "viewed"
		updated, err := a.DB.MarkViewed(ctx, account.ID, ids, viewed)
		if err != nil {
			return nil, itemError(err)
		}
		if len(updated) > 0 {
			event := store.GalleryViewed
			if !viewed {
				event = store.GalleryUnviewed
			}
			event.Publish(a.Events.Publish, account.ID, store.IDs{IDs: updated})
		}
		done := make(map[int64]bool, len(updated))
		for _, id := range updated {
			done[id] = true
		}
		for _, id := range ids {
			item := bulkResult{ID: id}
			if !done[id] {
				item.Error = "Item not found"
			}
			results = append(results, item)
		}
		return results, nil
	}
	for _, id := range ids {
		item := bulkResult{ID: id}
		var err error
		switch in.Action {
		case "delete":
			err = a.Media.Delete(ctx, account.ID, id)
			// One already gone, such as an upscaled copy whose item went first, is deleted.
			if errors.Is(err, sql.ErrNoRows) {
				err = nil
			}
		case "star", "hide", "neutral":
			_, item.Was, err = a.setVerdict(ctx, account, id, &in.Action)
		case "reference":
			_, err = a.addReference(ctx, account.ID, id)
		}
		if refused, ok := errors.AsType[plugin.ToolError](err); ok {
			item.Error = refused.Message
		} else if errors.Is(err, sql.ErrNoRows) {
			item.Error = "Item not found"
		} else if err != nil {
			item.Error = "Studio could not update this item"
		}
		results = append(results, item)
	}
	return results, nil
}

type collectionID struct {
	Collection string `json:"-" path:"collection"`
}

func (a API) collections(ctx context.Context, account store.Account, _ plugin.None) ([]store.Collection, error) {
	rows, err := a.DB.Collections(ctx, account.ID)
	return rows, itemError(err)
}

type holdingForm struct {
	IDs []string `json:"-" query:"id"`
}

// collectionsHolding names the collections every item asked about is in, which menus tick.
func (a API) collectionsHolding(ctx context.Context, account store.Account, in holdingForm) ([]string, error) {
	ids := make([]int64, 0, len(in.IDs))
	for _, raw := range in.IDs {
		id, _ := strconv.ParseInt(raw, 10, 64)
		ids = append(ids, id)
	}
	if !store.ValidSelection(ids) {
		return nil, plugin.ToolError{Message: "Choose up to 100 unique media IDs"}
	}
	return a.DB.CollectionsHolding(ctx, account.ID, ids)
}

func (a API) deleteCollection(ctx context.Context, account store.Account, in collectionID) (plugin.None, error) {
	err := a.DB.DeleteCollection(ctx, account.ID, in.Collection)
	if err == nil {
		store.CollectionDeleted.Publish(a.Events.Publish, account.ID, store.Removed{ID: in.Collection})
	}
	return plugin.None{}, itemError(err)
}

type collectionForm struct {
	collectionID
	Name     string   `json:"name"`
	MediaIDs *[]int64 `json:"mediaIds,omitempty"`
}

// saveCollection saves the collection its address names, or a new one.
func (a API) saveCollection(ctx context.Context, account store.Account, in collectionForm) (store.Collection, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 120 || len(in.Collection) > 128 ||
		in.MediaIDs != nil && len(*in.MediaIDs) > 0 && !store.ValidSelection(*in.MediaIDs) {
		return store.Collection{}, plugin.ToolError{Message: "Provide a collection name and up to 100 unique media IDs"}
	}
	row, err := a.DB.SaveCollection(ctx, account.ID, store.Collection{ID: cmp.Or(in.Collection, rand.Text()), Name: in.Name}, in.MediaIDs)
	if err == nil {
		store.CollectionSaved.Publish(a.Events.Publish, account.ID, row)
	}
	return row, itemError(err)
}

type collectionMediaForm struct {
	collectionID
	mediaSelection
}

func (a API) collect(ctx context.Context, account store.Account, in collectionMediaForm) (store.Collection, error) {
	return a.changeCollection(ctx, account.ID, in, true)
}

func (a API) uncollect(ctx context.Context, account store.Account, in collectionMediaForm) (store.Collection, error) {
	return a.changeCollection(ctx, account.ID, in, false)
}

func (a API) changeCollection(ctx context.Context, account int64, in collectionMediaForm, add bool) (store.Collection, error) {
	ids, err := a.selected(ctx, account, in.mediaSelection, false)
	if err != nil {
		return store.Collection{}, err
	}
	row, err := a.DB.ChangeCollectionMedia(ctx, account, in.Collection, ids, add)
	if err == nil {
		store.CollectionSaved.Publish(a.Events.Publish, account, row)
	}
	return row, itemError(err)
}
