package gallery

import (
	"cmp"
	"context"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

type timelineQuery struct {
	FilterQuery
	Period   string `json:"-" query:"period"`
	TimeZone string `json:"-" query:"timeZone"`
}

func (a API) timeline(ctx context.Context, account accounts.Account, in timelineQuery) ([]listing.GalleryPeriod, error) {
	filter, err := a.ParseFilter(ctx, account.ID, in.FilterQuery)
	zone, zoneErr := time.LoadLocation(cmp.Or(in.TimeZone, "UTC"))
	if err != nil || zoneErr != nil {
		return nil, Error(gallery.ErrTimeline)
	}
	buckets, err := a.Actions.Timeline(ctx, account.ID, filter, zone, cmp.Or(in.Period, "day"))
	return buckets, Error(err)
}

type kindQuery struct {
	Kind string `json:"-" query:"kind"`
}

func (a API) pageCounts(ctx context.Context, account accounts.Account, in kindQuery) (listing.GalleryCounts, error) {
	counts, err := a.Actions.Counts(ctx, account.ID, in.Kind)
	return counts, Error(err)
}

func (a API) facets(ctx context.Context, account accounts.Account, in FilterQuery) (listing.GalleryFacets, error) {
	filter, err := a.ParseFilter(ctx, account.ID, in)
	if err != nil {
		return listing.GalleryFacets{}, Error(gallery.ErrFilter)
	}
	facets, err := a.Actions.Facets(ctx, account.ID, filter)
	return facets, Error(err)
}

type tagQuery struct {
	FilterQuery
	Search string `json:"-" query:"search"`
}

// tags finds the tags a search names among the items a filter keeps, most used first.
func (a API) tags(ctx context.Context, account accounts.Account, in tagQuery) ([]listing.FacetValue, error) {
	filter, err := a.ParseFilter(ctx, account.ID, in.FilterQuery)
	if err != nil {
		return nil, Error(gallery.ErrFilter)
	}
	tags, err := a.DB.Listing.Tags(ctx, account.ID, filter, in.Search)
	return tags, Error(err)
}

type collectionID struct {
	Collection string `json:"-" path:"collection"`
}

func (a API) collections(ctx context.Context, account accounts.Account, _ plugin.None) ([]listing.Collection, error) {
	rows, err := a.DB.Listing.Collections(ctx, account.ID)
	return rows, Error(err)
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
		return nil, Error(gallery.ErrSelection)
	}
	return a.DB.Listing.CollectionsHolding(ctx, account.ID, ids)
}

func (a API) deleteCollection(ctx context.Context, account accounts.Account, in collectionID) (plugin.None, error) {
	return plugin.None{}, Error(a.Actions.DeleteCollection(ctx, account.ID, in.Collection))
}

type collectionForm struct {
	collectionID
	Name     string   `json:"name"`
	MediaIDs *[]int64 `json:"mediaIds,omitempty"`
}

// saveCollection saves the collection its address names, or a new one.
func (a API) saveCollection(ctx context.Context, account accounts.Account, in collectionForm) (listing.Collection, error) {
	row, err := a.Actions.SaveCollection(ctx, account.ID, in.Collection, in.Name, in.MediaIDs)
	return row, Error(err)
}

type collectionMediaForm struct {
	collectionID
	Selection
}

func (a API) collect(ctx context.Context, account accounts.Account, in collectionMediaForm) (listing.Collection, error) {
	return a.changeCollection(ctx, account.ID, in, true)
}

func (a API) uncollect(ctx context.Context, account accounts.Account, in collectionMediaForm) (listing.Collection, error) {
	return a.changeCollection(ctx, account.ID, in, false)
}

func (a API) changeCollection(ctx context.Context, account int64, in collectionMediaForm, add bool) (listing.Collection, error) {
	ids, err := a.Selected(ctx, account, in.Selection, false)
	if err != nil {
		return listing.Collection{}, err
	}
	row, err := a.Actions.ChangeCollection(ctx, account, in.Collection, ids, add)
	return row, Error(err)
}
