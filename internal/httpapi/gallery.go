package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// actions are the gallery's reads and changes, which the tools share.
func (a API) actions() gallery.Actions {
	actions := gallery.Actions{DB: a.DB, Files: a.Media, Queue: a.Queue, Publish: a.Events.Publish, Models: a.Gallery,
		Families: func(ctx context.Context) gallery.Families { return library.LoadModelFamilies(ctx, a.Radiance, a.DB) }}
	_, actions.Compare = a.Plugins["compare"]
	if dream := a.Plugins["dream"].Dream; dream != nil {
		actions.Discarded = dream.Discarded
	}
	return actions
}

// galleryError answers what the gallery's actions refuse, and names a missing record as an item.
func galleryError(err error) error {
	switch refused, _ := errors.AsType[gallery.Refusal](err); {
	case refused == gallery.ErrNoSimilar:
		return plugin.ConflictError(refused.Error())
	case refused == gallery.ErrNotImage:
		return plugin.Refuse(http.StatusUnprocessableEntity, refused.Error())
	case refused == gallery.ErrNotVideo:
		return plugin.Refuse(http.StatusUnprocessableEntity, "Select an available video")
	case refused != "", errors.Is(err, store.ErrDetails), errors.Is(err, store.ErrIssue), errors.Is(err, media.ErrFramePosition):
		return plugin.ToolError{Message: err.Error()}
	case errors.Is(err, media.ErrFrame), errors.Is(err, media.ErrNoVideo):
		return plugin.Refuse(http.StatusUnprocessableEntity, err.Error())
	}
	return itemError(err)
}

// filterQuery is a gallery filter as an address's query gives it.
type filterQuery struct {
	Aspects      []string `json:"-" query:"aspect"`
	Characters   []string `json:"-" query:"character"`
	Chats        string   `json:"-" query:"chats"`
	Collection   string   `json:"-" query:"collection"`
	Comparison   string   `json:"-" query:"comparison"`
	ComparisonID string   `json:"-" query:"comparison-id"`
	Comparisons  string   `json:"-" query:"comparisons"`
	// Discards lists what Dream's deck discarded, newest first, in place of the gallery.
	Discards        string   `json:"-" query:"discards"`
	Families        []string `json:"-" query:"family"`
	Folded          string   `json:"-" query:"folded"`
	From            string   `json:"-" query:"from"`
	HasVideo        string   `json:"-" query:"has-video"`
	Imported        string   `json:"-" query:"imported"`
	Kind            string   `json:"-" query:"kind"`
	LoRAs           []string `json:"-" query:"lora"`
	MaxDuration     string   `json:"-" query:"max-duration"`
	MinDuration     string   `json:"-" query:"min-duration"`
	Models          []string `json:"-" query:"model"`
	Origins         []string `json:"-" query:"origin"`
	OriginRef       string   `json:"-" query:"origin-ref"`
	OriginRefPrefix string   `json:"-" query:"origin-ref-prefix"`
	Originals       string   `json:"-" query:"originals"`
	Review          string   `json:"-" query:"review"`
	Search          string   `json:"-" query:"q"`
	Seed            string   `json:"-" query:"seed"`
	Set             string   `json:"-" query:"set"`
	Sizes           []string `json:"-" query:"size"`
	Sort            string   `json:"-" query:"sort"`
	Tags            []string `json:"-" query:"tag"`
	Until           string   `json:"-" query:"until"`
	Uploads         string   `json:"-" query:"uploads"`
	Upscales        string   `json:"-" query:"upscales"`
	Verdict         string   `json:"-" query:"verdict"`
	Viewed          string   `json:"-" query:"viewed"`
}

// mediaQuery is a gallery listing's filter with the ways it names items.
type mediaQuery struct {
	filterQuery
	// IDs keeps each item named, in the order given, such as the media a comparison shows.
	IDs []string `json:"-" query:"id"`
	// Similar lists the items that look most like those taken together, closest first, within the filter.
	Similar    []string `json:"-" query:"similar"`
	Strictness string   `json:"-" query:"strictness"`
}

// mediaQueryOf reads a listing's query string as plugin.Handle reads its address.
func mediaQueryOf(values url.Values) mediaQuery {
	var q mediaQuery
	for _, part := range []reflect.Value{reflect.ValueOf(&q).Elem(), reflect.ValueOf(&q.filterQuery).Elem()} {
		for f, v := range part.Fields() {
			if f.Type.Kind() == reflect.Slice {
				v.Set(reflect.ValueOf(values[f.Tag.Get("query")]))
			} else if f.Type.Kind() == reflect.String {
				v.SetString(values.Get(f.Tag.Get("query")))
			}
		}
	}
	return q
}

func (a API) parseGallery(ctx context.Context, account int64, q filterQuery) (store.GalleryFilter, error) {
	f := store.GalleryFilter{Kind: q.Kind, Models: q.Models, Families: q.Families, Verdict: q.Verdict,
		Search: q.Search, Sort: q.Sort, Seed: q.Seed,
		OriginRef: q.OriginRef, OriginRefPrefix: q.OriginRefPrefix, Review: q.Review, Collection: q.Collection,
		LoRAs: q.LoRAs, Tags: q.Tags, Characters: q.Characters, Sizes: q.Sizes, Aspects: q.Aspects, Origins: q.Origins,
		Comparison: q.Comparison}
	for out, v := range map[*int64]string{&f.ComparisonID: q.ComparisonID, &f.Set: q.Set} {
		if v != "" {
			n, err := positive(v)
			if err != nil {
				return f, err
			}
			*out = n
		}
	}
	for out, v := range map[**int64]string{&f.From: q.From, &f.Until: q.Until} {
		if v != "" {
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
	for out, v := range map[**float64]string{&f.MinDuration: q.MinDuration, &f.MaxDuration: q.MaxDuration} {
		if v != "" {
			n, err := strconv.ParseFloat(v, 64)
			if err != nil {
				return f, err
			}
			*out = &n
		}
	}
	for out, v := range map[**bool]string{&f.Video: q.HasVideo, &f.Viewed: q.Viewed} {
		if v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				return f, err
			}
			*out = &b
		}
	}
	var discards bool
	for out, v := range map[*bool]string{&discards: q.Discards, &f.Originals: q.Originals, &f.Imported: q.Imported, &f.Uploads: q.Uploads, &f.Upscales: q.Upscales,
		&f.Folded: q.Folded, &f.Chats: q.Chats, &f.Comparisons: q.Comparisons} {
		if v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				return f, err
			}
			*out = b
		}
	}
	return f, a.actions().Resolve(ctx, account, &f, discards)
}

// listing reads a listing's filter from its query; empty is true when similar finds nothing alike,
// which lists nothing rather than everything, and pending when that is because its item has no vector yet.
func (a API) listing(ctx context.Context, owner int64, q mediaQuery) (f store.GalleryFilter, empty, pending bool, err error) {
	f, err = a.parseGallery(ctx, owner, q.filterQuery)
	if err != nil || f.Sort == "shuffle" && f.Seed == "" {
		return f, false, false, plugin.ToolError{Message: "Invalid gallery filter; shuffle sort needs a seed"}
	}
	for _, raw := range q.IDs {
		id, err := positive(raw)
		if err != nil {
			return f, false, false, plugin.ToolError{Message: "Invalid item ID"}
		}
		f.IDs = append(f.IDs, id)
	}
	// Similar's ranking narrows the gallery, so only IDs asked for by name are chosen.
	f.Chosen = len(f.IDs) > 0
	if len(q.Similar) == 0 {
		// Items asked for by ID keep their order, as Similar's do.
		f.Ranked = len(q.IDs) == 0 && store.Ranks(f.Search)
		return f, false, false, nil
	}
	to := make([]int64, 0, len(q.Similar))
	for _, raw := range q.Similar {
		id, err := positive(raw)
		if err != nil {
			return f, false, false, plugin.ToolError{Message: "Invalid item ID"}
		}
		to = append(to, id)
	}
	pending, err = a.actions().Alike(ctx, owner, &f, to, q.Strictness)
	if err != nil {
		return f, false, false, galleryError(err)
	}
	empty = len(f.IDs) == 0
	return f, empty, empty && pending, nil
}

type mediaListing struct {
	mediaQuery
	pageQuery
	// All answers every match's ID instead of a page of items.
	All string `json:"-" query:"ids"`
}

type mediaPage struct {
	Items []store.Media `json:"items"`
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

func (a API) listMedia(ctx context.Context, account store.Account, in mediaListing) (mediaPage, error) {
	f, empty, pending, err := a.listing(ctx, account.ID, in.mediaQuery)
	if err != nil {
		return mediaPage{}, err
	}
	limit, err := in.limit()
	if err != nil {
		return mediaPage{}, err
	}
	result := mediaPage{Items: []store.Media{}, Pending: pending}
	if empty {
		return result, nil
	}
	if in.All == "true" {
		result.IDs, err = a.DB.GalleryIDs(ctx, account.ID, f)
		return result, galleryError(err)
	}
	result.Ranked = f.Ranked
	result.Items, result.NextCursor, err = a.actions().Page(ctx, account.ID, f, in.Cursor, limit)
	if err != nil {
		return mediaPage{}, galleryError(err)
	}
	for _, item := range result.Items {
		if f.Ranked && item.Close {
			result.Close = append(result.Close, item.ID)
		}
	}
	return result, nil
}

type mediaID struct {
	ID int64 `json:"-" path:"id" label:"media"`
}

func (a API) versions(ctx context.Context, account store.Account, in mediaID) ([]store.Media, error) {
	versions, err := a.actions().Versions(ctx, account.ID, in.ID)
	return versions, galleryError(err)
}

func (a API) upscales(ctx context.Context, account store.Account, in mediaID) ([]store.Upscale, error) {
	upscales, err := a.actions().Upscales(ctx, account.ID, in.ID)
	return upscales, galleryError(err)
}

func (a API) derived(ctx context.Context, account store.Account, in mediaID) ([]store.Media, error) {
	derived, err := a.DB.Derived(ctx, account.ID, in.ID)
	return derived, galleryError(err)
}

type detailsForm struct {
	mediaID
	Title *string `json:"title"`
	Notes *string `json:"notes"`
}

func (a API) editMedia(ctx context.Context, account store.Account, in detailsForm) (store.Media, error) {
	item, err := a.actions().Edit(ctx, account.ID, in.ID, in.Title, in.Notes)
	return item, galleryError(err)
}

type upscaleForm struct {
	mediaID
	UpscaleID *int64 `json:"upscaleId"`
}

func (a API) showUpscale(ctx context.Context, account store.Account, in upscaleForm) (store.Media, error) {
	item, err := a.actions().ShowUpscale(ctx, account.ID, in.ID, in.UpscaleID)
	return item, galleryError(err)
}

type verdictForm struct {
	mediaID
	Verdict string `json:"verdict"`
}

func (a API) rate(ctx context.Context, account store.Account, in verdictForm) (store.Media, error) {
	item, _, err := a.actions().Rate(ctx, account, in.ID, &in.Verdict)
	return item, galleryError(err)
}

func (a API) undoVerdict(ctx context.Context, account store.Account, in mediaID) (store.Media, error) {
	item, _, err := a.actions().Rate(ctx, account, in.ID, nil)
	return item, galleryError(err)
}

type reportForm struct {
	mediaID
	Issue string `json:"issue"`
}

func (a API) report(ctx context.Context, account store.Account, in reportForm) (store.Media, error) {
	item, err := a.actions().Report(ctx, account.ID, in.ID, in.Issue)
	return item, galleryError(err)
}

type setListing struct {
	filterQuery
	pageQuery
}

func (a API) listSets(ctx context.Context, account store.Account, in setListing) (listPage[store.GallerySet], error) {
	var none listPage[store.GallerySet]
	sort := in.Sort
	in.Sort = ""
	f, err := a.parseGallery(ctx, account.ID, in.filterQuery)
	if err != nil || !store.ValidSetSort(sort) {
		return none, plugin.ToolError{Message: "Invalid set filter"}
	}
	f.Sort = sort
	limit, err := in.limit()
	if err != nil {
		return none, err
	}
	sets, next, err := a.actions().Sets(ctx, account.ID, f, in.Cursor, limit)
	if err != nil {
		return none, galleryError(err)
	}
	return listPage[store.GallerySet]{Items: sets, NextCursor: next}, nil
}

type setForm struct {
	Set    int64   `json:"-" path:"set" label:"set"`
	Title  *string `json:"title"`
	Notes  *string `json:"notes"`
	Pinned *bool   `json:"pinned"`
}

func (a API) updateSet(ctx context.Context, account store.Account, in setForm) (store.GallerySet, error) {
	for _, words := range []*string{in.Title, in.Notes} {
		if words != nil {
			*words = strings.TrimSpace(*words)
		}
	}
	set, err := a.actions().UpdateSet(ctx, account.ID, in.Set, in.Title, in.Notes, in.Pinned)
	return set, galleryError(err)
}
