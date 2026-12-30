package gallery

import (
	"context"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

type mediaListing struct {
	MediaQuery
	core.PageQuery
	// All answers every match's ID instead of a page of items.
	All string `json:"-" query:"ids"`
}

type mediaPage struct {
	Items []items.Media `json:"items"`
	// IDs answers ids=true: every match's ID, in no order, without the items.
	IDs        []int64 `json:"ids,omitempty"`
	NextCursor string  `json:"nextCursor,omitempty"`
	// Pending means similar's item has no vector yet, so nothing is listed for now.
	Pending bool `json:"pending,omitempty"`
	// Ranked means a search of several words lists its best matches first, each kind in the sort's order.
	Ranked bool `json:"ranked,omitempty"`
	// Close are the IDs of the items holding most of the search's words rather than all, which come last.
	Close []int64 `json:"close,omitempty"`
}

func (a API) listMedia(ctx context.Context, account accounts.Account, in mediaListing) (mediaPage, error) {
	query, err := in.parse()
	if err != nil {
		return mediaPage{}, err
	}
	listing, err := a.Actions.Listing(ctx, account.ID, query)
	if err != nil {
		return mediaPage{}, listingError(err)
	}
	f := listing.Filter
	limit, err := in.Size()
	if err != nil {
		return mediaPage{}, err
	}
	result := mediaPage{Items: []items.Media{}, Pending: listing.Empty && listing.Pending}
	if listing.Empty {
		return result, nil
	}
	if in.All == "true" {
		result.IDs, err = a.DB.Listing.GalleryIDs(ctx, account.ID, f)
		return result, Error(err)
	}
	result.Ranked = f.Ranked
	result.Items, result.NextCursor, err = a.Actions.Page(ctx, account.ID, f, in.Cursor, limit)
	if err != nil {
		return mediaPage{}, Error(err)
	}
	for _, item := range result.Items {
		if f.Ranked && item.Close {
			result.Close = append(result.Close, item.ID)
		}
	}
	return result, nil
}

// MediaID is the item a route's address names.
type MediaID struct {
	ID int64 `json:"-" path:"id" label:"media"`
}

func (a API) versions(ctx context.Context, account accounts.Account, in MediaID) ([]items.Media, error) {
	versions, err := a.Actions.Versions(ctx, account.ID, in.ID)
	return versions, Error(err)
}

func (a API) upscales(ctx context.Context, account accounts.Account, in MediaID) ([]items.Upscale, error) {
	upscales, err := a.Actions.Upscales(ctx, account.ID, in.ID)
	return upscales, Error(err)
}

func (a API) derived(ctx context.Context, account accounts.Account, in MediaID) ([]items.Media, error) {
	derived, err := a.DB.Items.Derived(ctx, account.ID, in.ID)
	return derived, Error(err)
}

type detailsForm struct {
	MediaID
	Title *string `json:"title"`
	Notes *string `json:"notes"`
}

func (a API) editMedia(ctx context.Context, account accounts.Account, in detailsForm) (items.Media, error) {
	item, err := a.Actions.Edit(ctx, account.ID, in.ID, in.Title, in.Notes)
	return item, Error(err)
}

type upscaleForm struct {
	MediaID
	UpscaleID *int64 `json:"upscaleId"`
}

func (a API) showUpscale(ctx context.Context, account accounts.Account, in upscaleForm) (items.Media, error) {
	item, err := a.Actions.ShowUpscale(ctx, account.ID, in.ID, in.UpscaleID)
	return item, Error(err)
}

type verdictForm struct {
	MediaID
	Verdict string `json:"verdict"`
}

func (a API) rate(ctx context.Context, account accounts.Account, in verdictForm) (items.Media, error) {
	item, _, err := a.Actions.Rate(ctx, account, in.ID, &in.Verdict)
	return item, Error(err)
}

func (a API) undoVerdict(ctx context.Context, account accounts.Account, in MediaID) (items.Media, error) {
	item, _, err := a.Actions.Rate(ctx, account, in.ID, nil)
	return item, Error(err)
}

type reportForm struct {
	MediaID
	Issue string `json:"issue"`
}

func (a API) report(ctx context.Context, account accounts.Account, in reportForm) (items.Media, error) {
	item, err := a.Actions.Report(ctx, account.ID, in.ID, in.Issue)
	return item, Error(err)
}

type setListing struct {
	FilterQuery
	core.PageQuery
}

func (a API) listSets(ctx context.Context, account accounts.Account, in setListing) (core.Page[items.GallerySet], error) {
	var none core.Page[items.GallerySet]
	sort := in.Sort
	in.Sort = ""
	f, err := a.ParseFilter(ctx, account.ID, in.FilterQuery)
	if err != nil || !listing.ValidSetSort(sort) {
		return none, plugin.ToolError{Message: "Invalid set filter"}
	}
	f.Sort = sort
	limit, err := in.Size()
	if err != nil {
		return none, err
	}
	sets, next, err := a.Actions.Sets(ctx, account.ID, f, in.Cursor, limit)
	if err != nil {
		return none, Error(err)
	}
	return core.Page[items.GallerySet]{Items: sets, NextCursor: next}, nil
}

type setForm struct {
	Set    int64   `json:"-" path:"set" label:"set"`
	Title  *string `json:"title"`
	Notes  *string `json:"notes"`
	Pinned *bool   `json:"pinned"`
}

func (a API) updateSet(ctx context.Context, account accounts.Account, in setForm) (items.GallerySet, error) {
	set, err := a.Actions.UpdateSet(ctx, account.ID, in.Set, in.Title, in.Notes, in.Pinned)
	return set, Error(err)
}

func (a API) getMedia(ctx context.Context, account accounts.Account, in MediaID) (items.Media, error) {
	item, err := a.Actions.Item(ctx, account.ID, in.ID)
	return item, core.ItemError(err)
}

func (a API) deleteMedia(ctx context.Context, account accounts.Account, in MediaID) (plugin.None, error) {
	return plugin.None{}, core.ItemError(a.Media.Delete(ctx, account.ID, in.ID))
}

type marksForm struct {
	MediaID
	items.MediaMarks
}

func (a API) markMedia(ctx context.Context, account accounts.Account, in marksForm) (items.Media, error) {
	item, err := a.Actions.Mark(ctx, account.ID, in.ID, in.MediaMarks)
	return item, Error(err)
}
