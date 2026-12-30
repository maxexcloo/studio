package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// actions are the gallery's reads and changes, which the tools share.
func (a API) actions() gallery.Actions {
	actions := gallery.Actions{DB: a.DB, Files: a.Media, Publish: a.Events.Publish, Models: a.Gallery,
		Families: func(ctx context.Context) gallery.Families { return modelrecords.LoadFamilies(ctx, a.Radiance, a.DB) }}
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
	case refused != "", errors.Is(err, items.ErrDetails), errors.Is(err, items.ErrIssue), errors.Is(err, media.ErrFramePosition):
		return plugin.ToolError{Message: err.Error()}
	case errors.Is(err, media.ErrFrame), errors.Is(err, media.ErrNoVideo):
		return plugin.Refuse(http.StatusUnprocessableEntity, err.Error())
	}
	return core.ItemError(err)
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

// read parses a value an address gives, or gives nil for none; err keeps what couldn't be read.
func read[T any](value string, parse func(string) (T, error), err *error) *T {
	if value == "" {
		return nil
	}
	out, bad := parse(value)
	if bad != nil {
		*err = bad
		return nil
	}
	return &out
}

// moment reads milliseconds, a time or a day in UTC as milliseconds.
func moment(value string) (int64, error) {
	if ms, err := strconv.ParseInt(value, 10, 64); err == nil {
		return ms, nil
	}
	t, err := time.Parse(time.RFC3339, value)
	if err != nil {
		t, err = time.Parse(time.DateOnly, value)
	}
	return t.UnixMilli(), err
}

// parse reads an address's filter as a query that names no items.
func (q filterQuery) parse() (gallery.Query, error) {
	var err error
	on := func(value string) bool {
		b := read(value, strconv.ParseBool, &err)
		return b != nil && *b
	}
	id := func(value string) (n int64) {
		if given := read(value, core.Positive, &err); given != nil {
			n = *given
		}
		return n
	}
	seconds := func(value string) (float64, error) { return strconv.ParseFloat(value, 64) }
	return gallery.Query{Discards: on(q.Discards), Filter: listing.GalleryFilter{Kind: q.Kind, Models: q.Models, Families: q.Families, Verdict: q.Verdict,
		Search: q.Search, Sort: q.Sort, Seed: q.Seed,
		OriginRef: q.OriginRef, OriginRefPrefix: q.OriginRefPrefix, Review: q.Review, Collection: q.Collection,
		LoRAs: q.LoRAs, Tags: q.Tags, Characters: q.Characters, Sizes: q.Sizes, Aspects: q.Aspects, Origins: q.Origins,
		Comparison: q.Comparison, ComparisonID: id(q.ComparisonID), Set: id(q.Set),
		From: read(q.From, moment, &err), Until: read(q.Until, moment, &err),
		MinDuration: read(q.MinDuration, seconds, &err), MaxDuration: read(q.MaxDuration, seconds, &err),
		Video: read(q.HasVideo, strconv.ParseBool, &err), Viewed: read(q.Viewed, strconv.ParseBool, &err),
		Originals: on(q.Originals), Imported: on(q.Imported), Uploads: on(q.Uploads), Upscales: on(q.Upscales),
		Folded: on(q.Folded), Chats: on(q.Chats), Comparisons: on(q.Comparisons)}}, err
}

// parseGallery reads an address's filter, readied to query.
func (a API) parseGallery(ctx context.Context, account int64, in filterQuery) (listing.GalleryFilter, error) {
	q, err := in.parse()
	if err != nil {
		return q.Filter, err
	}
	err = a.actions().Resolve(ctx, account, &q.Filter, q.Discards)
	return q.Filter, err
}

// parse reads a listing's address.
func (q mediaQuery) parse() (gallery.Query, error) {
	out, err := q.filterQuery.parse()
	if err != nil || q.Sort == "shuffle" && q.Seed == "" {
		return out, errListing
	}
	for _, list := range []struct {
		from []string
		to   *[]int64
	}{{q.IDs, &out.IDs}, {q.Similar, &out.Similar}} {
		for _, raw := range list.from {
			id, err := core.Positive(raw)
			if err != nil {
				return out, plugin.ToolError{Message: "Invalid item ID"}
			}
			*list.to = append(*list.to, id)
		}
	}
	out.Strictness = q.Strictness
	return out, nil
}

var errListing = plugin.ToolError{Message: "Invalid gallery filter; shuffle sort needs a seed"}

// listingError is galleryError for a listing, whose filter is refused in words of its own.
func listingError(err error) error {
	if errors.Is(err, gallery.ErrFilter) || errors.Is(err, gallery.ErrNoDiscards) {
		return errListing
	}
	return galleryError(err)
}

type mediaListing struct {
	mediaQuery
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
	listing, err := a.actions().Listing(ctx, account.ID, query)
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

func (a API) versions(ctx context.Context, account accounts.Account, in mediaID) ([]items.Media, error) {
	versions, err := a.actions().Versions(ctx, account.ID, in.ID)
	return versions, galleryError(err)
}

func (a API) upscales(ctx context.Context, account accounts.Account, in mediaID) ([]items.Upscale, error) {
	upscales, err := a.actions().Upscales(ctx, account.ID, in.ID)
	return upscales, galleryError(err)
}

func (a API) derived(ctx context.Context, account accounts.Account, in mediaID) ([]items.Media, error) {
	derived, err := a.DB.Items.Derived(ctx, account.ID, in.ID)
	return derived, galleryError(err)
}

type detailsForm struct {
	mediaID
	Title *string `json:"title"`
	Notes *string `json:"notes"`
}

func (a API) editMedia(ctx context.Context, account accounts.Account, in detailsForm) (items.Media, error) {
	item, err := a.actions().Edit(ctx, account.ID, in.ID, in.Title, in.Notes)
	return item, galleryError(err)
}

type upscaleForm struct {
	mediaID
	UpscaleID *int64 `json:"upscaleId"`
}

func (a API) showUpscale(ctx context.Context, account accounts.Account, in upscaleForm) (items.Media, error) {
	item, err := a.actions().ShowUpscale(ctx, account.ID, in.ID, in.UpscaleID)
	return item, galleryError(err)
}

type verdictForm struct {
	mediaID
	Verdict string `json:"verdict"`
}

func (a API) rate(ctx context.Context, account accounts.Account, in verdictForm) (items.Media, error) {
	item, _, err := a.actions().Rate(ctx, account, in.ID, &in.Verdict)
	return item, galleryError(err)
}

func (a API) undoVerdict(ctx context.Context, account accounts.Account, in mediaID) (items.Media, error) {
	item, _, err := a.actions().Rate(ctx, account, in.ID, nil)
	return item, galleryError(err)
}

type reportForm struct {
	mediaID
	Issue string `json:"issue"`
}

func (a API) report(ctx context.Context, account accounts.Account, in reportForm) (items.Media, error) {
	item, err := a.actions().Report(ctx, account.ID, in.ID, in.Issue)
	return item, galleryError(err)
}

type setListing struct {
	filterQuery
	core.PageQuery
}

func (a API) listSets(ctx context.Context, account accounts.Account, in setListing) (core.Page[items.GallerySet], error) {
	var none core.Page[items.GallerySet]
	sort := in.Sort
	in.Sort = ""
	f, err := a.parseGallery(ctx, account.ID, in.filterQuery)
	if err != nil || !listing.ValidSetSort(sort) {
		return none, plugin.ToolError{Message: "Invalid set filter"}
	}
	f.Sort = sort
	limit, err := in.Size()
	if err != nil {
		return none, err
	}
	sets, next, err := a.actions().Sets(ctx, account.ID, f, in.Cursor, limit)
	if err != nil {
		return none, galleryError(err)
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
	set, err := a.actions().UpdateSet(ctx, account.ID, in.Set, in.Title, in.Notes, in.Pinned)
	return set, galleryError(err)
}
