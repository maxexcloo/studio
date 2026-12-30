package httpapi

import (
	"cmp"
	"context"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

type timelineQuery struct {
	filterQuery
	Period   string `json:"-" query:"period"`
	TimeZone string `json:"-" query:"timeZone"`
}

func (a API) timeline(ctx context.Context, account accounts.Account, in timelineQuery) ([]listing.GalleryPeriod, error) {
	filter, err := a.parseGallery(ctx, account.ID, in.filterQuery)
	zone, zoneErr := time.LoadLocation(cmp.Or(in.TimeZone, "UTC"))
	if err != nil || zoneErr != nil {
		return nil, galleryError(gallery.ErrTimeline)
	}
	buckets, err := a.actions().Timeline(ctx, account.ID, filter, zone, cmp.Or(in.Period, "day"))
	return buckets, galleryError(err)
}

type kindQuery struct {
	Kind string `json:"-" query:"kind"`
}

func (a API) pageCounts(ctx context.Context, account accounts.Account, in kindQuery) (listing.GalleryCounts, error) {
	counts, err := a.actions().Counts(ctx, account.ID, in.Kind)
	return counts, galleryError(err)
}

func (a API) facets(ctx context.Context, account accounts.Account, in filterQuery) (listing.GalleryFacets, error) {
	filter, err := a.parseGallery(ctx, account.ID, in)
	if err != nil {
		return listing.GalleryFacets{}, galleryError(gallery.ErrFilter)
	}
	facets, err := a.actions().Facets(ctx, account.ID, filter)
	return facets, galleryError(err)
}

type tagQuery struct {
	filterQuery
	Search string `json:"-" query:"search"`
}

// tags finds the tags a search names among the items a filter keeps, most used first.
func (a API) tags(ctx context.Context, account accounts.Account, in tagQuery) ([]listing.FacetValue, error) {
	filter, err := a.parseGallery(ctx, account.ID, in.filterQuery)
	if err != nil {
		return nil, galleryError(gallery.ErrFilter)
	}
	tags, err := a.DB.Listing.Tags(ctx, account.ID, filter, in.Search)
	return tags, galleryError(err)
}

// descriptions reports the administrator's pass over gallery captions and vectors.
func (a API) descriptions(ctx context.Context, account accounts.Account, _ plugin.None) (gallery.Status, error) {
	return a.describing(ctx, account, a.Gallery.Status)
}

// describe starts that pass.
func (a API) describe(ctx context.Context, account accounts.Account, _ plugin.None) (gallery.Status, error) {
	return a.describing(ctx, account, a.Gallery.CatchUp)
}

func (a API) describing(ctx context.Context, account accounts.Account, read func(context.Context) (gallery.Status, error)) (gallery.Status, error) {
	if err := core.Administrators(account); err != nil {
		return gallery.Status{}, err
	}
	if !a.Gallery.Configured() {
		return gallery.Status{}, plugin.ConflictError("Gallery descriptions need a vision or embedding model")
	}
	status, err := read(ctx)
	return status, galleryError(err)
}

// assistantStatus is whether anyone is here and the model Studio's background work uses now.
func (a API) assistantStatus(ctx context.Context, account accounts.Account, _ plugin.None) (radiance.AssistantStatus, error) {
	if err := core.Administrators(account); err != nil || a.Assistant == nil {
		return radiance.AssistantStatus{}, err
	}
	return a.Assistant.Status(radiance.WithAccount(ctx, account)), nil
}

type marksForm struct {
	mediaID
	items.MediaMarks
}

func (a API) markMedia(ctx context.Context, account accounts.Account, in marksForm) (items.Media, error) {
	item, err := a.actions().Mark(ctx, account.ID, in.ID, in.MediaMarks)
	return item, galleryError(err)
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
		if !items.ValidSelection(s.IDs) {
			return nil, galleryError(gallery.ErrSelection)
		}
		return s.IDs, nil
	}
	values, err := url.ParseQuery(s.Query)
	if err != nil {
		return nil, galleryError(gallery.ErrFilter)
	}
	query, err := mediaQueryOf(values).parse()
	if err != nil {
		return nil, err
	}
	ids, err := a.actions().Select(ctx, owner, query, s.UpTo, s.Except)
	if err != nil {
		return nil, listingError(err)
	}
	if len(ids) == 0 && !allowEmpty {
		return nil, galleryError(gallery.ErrNothingSelected)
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

func (a API) bulkMedia(ctx context.Context, account accounts.Account, in bulkForm) ([]bulkResult, error) {
	if !slices.Contains(gallery.BulkActions, in.Action) {
		return nil, galleryError(gallery.ErrBulk)
	}
	ids, err := a.selected(ctx, account.ID, in.mediaSelection, in.Action == "viewed" || in.Action == "unviewed")
	if err != nil {
		return nil, err
	}
	changed, err := a.actions().Bulk(ctx, account, ids, in.Action)
	if err != nil {
		return nil, galleryError(err)
	}
	results := make([]bulkResult, len(changed))
	for i, item := range changed {
		results[i] = bulkResult(item)
	}
	return results, nil
}

type collectionID struct {
	Collection string `json:"-" path:"collection"`
}

func (a API) collections(ctx context.Context, account accounts.Account, _ plugin.None) ([]listing.Collection, error) {
	rows, err := a.DB.Listing.Collections(ctx, account.ID)
	return rows, galleryError(err)
}

type holdingForm struct {
	IDs []string `json:"-" query:"id"`
}

// collectionsHolding names the collections every item asked about is in, which menus tick.
func (a API) collectionsHolding(ctx context.Context, account accounts.Account, in holdingForm) ([]string, error) {
	ids := make([]int64, 0, len(in.IDs))
	for _, raw := range in.IDs {
		id, _ := strconv.ParseInt(raw, 10, 64)
		ids = append(ids, id)
	}
	if !items.ValidSelection(ids) {
		return nil, galleryError(gallery.ErrSelection)
	}
	return a.DB.Listing.CollectionsHolding(ctx, account.ID, ids)
}

func (a API) deleteCollection(ctx context.Context, account accounts.Account, in collectionID) (plugin.None, error) {
	return plugin.None{}, galleryError(a.actions().DeleteCollection(ctx, account.ID, in.Collection))
}

type collectionForm struct {
	collectionID
	Name     string   `json:"name"`
	MediaIDs *[]int64 `json:"mediaIds,omitempty"`
}

// saveCollection saves the collection its address names, or a new one.
func (a API) saveCollection(ctx context.Context, account accounts.Account, in collectionForm) (listing.Collection, error) {
	row, err := a.actions().SaveCollection(ctx, account.ID, in.Collection, in.Name, in.MediaIDs)
	return row, galleryError(err)
}

type collectionMediaForm struct {
	collectionID
	mediaSelection
}

func (a API) collect(ctx context.Context, account accounts.Account, in collectionMediaForm) (listing.Collection, error) {
	return a.changeCollection(ctx, account.ID, in, true)
}

func (a API) uncollect(ctx context.Context, account accounts.Account, in collectionMediaForm) (listing.Collection, error) {
	return a.changeCollection(ctx, account.ID, in, false)
}

func (a API) changeCollection(ctx context.Context, account int64, in collectionMediaForm, add bool) (listing.Collection, error) {
	ids, err := a.selected(ctx, account, in.mediaSelection, false)
	if err != nil {
		return listing.Collection{}, err
	}
	row, err := a.actions().ChangeCollection(ctx, account, in.Collection, ids, add)
	return row, galleryError(err)
}
