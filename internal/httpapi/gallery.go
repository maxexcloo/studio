package httpapi

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/store"
)

func validVerdict(v string) bool { return v == "star" || v == "hide" || v == "neutral" }

func (a API) filterValid(f store.GalleryFilter) bool {
	_, compare := a.Plugins["compare"]
	return f.Valid(compare)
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
	if !a.filterValid(f) {
		return f, errors.New("Invalid gallery filter")
	}
	if len(f.Families) > 0 {
		library.LoadModelFamilies(ctx, a.Radiance, a.DB).Apply(&f)
	}
	if discards {
		dream := a.Plugins["dream"].Dream
		if dream == nil {
			return f, errors.New("Discards need Dream")
		}
		return f, dream.Discarded(ctx, account, &f)
	}
	return f, nil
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
	if len(q.Similar) > gallery.MaxSimilar {
		return f, false, false, plugin.ToolError{Message: "Too many items to find similar ones to"}
	}
	to := make([]int64, 0, len(q.Similar))
	for _, raw := range q.Similar {
		id, err := positive(raw)
		if err != nil {
			return f, false, false, plugin.ToolError{Message: "Invalid item ID"}
		}
		if _, err := a.DB.Media(ctx, owner, id); err != nil {
			return f, false, false, itemError(err)
		}
		to = append(to, id)
	}
	strictness := cmp.Or(q.Strictness, "similar")
	if gallery.Strictness[strictness] == 0 {
		return f, false, false, plugin.ToolError{Message: "Choose a strictness of close, similar or loose"}
	}
	f.IDs, pending, err = a.Gallery.Similar(ctx, owner, to, strictness)
	if errors.Is(err, gallery.ErrOff) {
		return f, false, false, plugin.ConflictError("Similar needs a gallery embedding model")
	}
	if err != nil {
		return f, false, false, itemError(err)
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
		return result, itemError(err)
	}
	chronological := f.Chronological()
	result.Ranked = f.Ranked
	cursor, ok := store.ParseGalleryCursor(in.Cursor, chronological)
	if !ok {
		return mediaPage{}, plugin.ToolError{Message: "Invalid cursor"}
	}
	result.Items, err = a.DB.Gallery(ctx, account.ID, f, cursor, limit+1)
	if err != nil {
		return mediaPage{}, itemError(err)
	}
	if len(result.Items) > limit {
		result.Items = result.Items[:limit]
		result.NextCursor = store.NextGalleryCursor(result.Items[limit-1], cursor, limit, chronological)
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
	if _, err := a.DB.Media(ctx, account.ID, in.ID); err != nil {
		return nil, itemError(err)
	}
	versions, err := a.DB.Versions(ctx, account.ID, in.ID)
	return versions, itemError(err)
}

// upscales lists an item's upscaled copies, newest first, each upscaler named as its card would be.
func (a API) upscales(ctx context.Context, account store.Account, in mediaID) ([]store.Upscale, error) {
	upscales, err := a.DB.Upscales(ctx, account.ID, in.ID)
	if err != nil {
		return nil, itemError(err)
	}
	if len(upscales) > 0 {
		nameOf := radiance.ModelNamer(ctx, a.DB)
		for i, u := range upscales {
			if u.ModelName == "" && u.Model != "" {
				upscales[i].ModelName = nameOf(u.Model)
			}
		}
	}
	return upscales, nil
}

func (a API) derived(ctx context.Context, account store.Account, in mediaID) ([]store.Media, error) {
	derived, err := a.DB.Derived(ctx, account.ID, in.ID)
	return derived, itemError(err)
}

type detailsForm struct {
	mediaID
	Title *string `json:"title"`
	Notes *string `json:"notes"`
}

func (a API) editMedia(ctx context.Context, account store.Account, in detailsForm) (store.Media, error) {
	if err := store.CheckDetails(in.Title, in.Notes); err != nil {
		return store.Media{}, plugin.ToolError{Message: err.Error()}
	}
	item, err := a.DB.EditMedia(ctx, account.ID, in.ID, in.Title, in.Notes)
	if err == nil {
		store.MediaUpdated.Publish(a.Events.Publish, account.ID, item)
	}
	return item, itemError(err)
}

type upscaleForm struct {
	mediaID
	UpscaleID *int64 `json:"upscaleId"`
}

// showUpscale shows one of an item's upscaled copies in its place, or the original without one.
func (a API) showUpscale(ctx context.Context, account store.Account, in upscaleForm) (store.Media, error) {
	item, err := a.DB.ShowUpscale(ctx, account.ID, in.ID, in.UpscaleID)
	if err == nil {
		store.MediaUpdated.Publish(a.Events.Publish, account.ID, item)
	}
	return item, itemError(err)
}

type verdictForm struct {
	mediaID
	Verdict string `json:"verdict"`
}

func (a API) rate(ctx context.Context, account store.Account, in verdictForm) (store.Media, error) {
	if !validVerdict(in.Verdict) {
		return store.Media{}, plugin.ToolError{Message: "Choose star, hide or neutral"}
	}
	item, _, err := a.setVerdict(ctx, account, in.ID, &in.Verdict)
	return item, err
}

func (a API) undoVerdict(ctx context.Context, account store.Account, in mediaID) (store.Media, error) {
	item, _, err := a.setVerdict(ctx, account, in.ID, nil)
	return item, err
}

// setVerdict also answers the verdict the item had.
func (a API) setVerdict(ctx context.Context, account store.Account, id int64, verdict *string) (store.Media, string, error) {
	item, was, err := a.Queue.Rate(ctx, account, id, verdict)
	return item, was, itemError(err)
}

type reportForm struct {
	mediaID
	Issue string `json:"issue"`
}

// report records what is wrong with an item, which Taste and Dream read as a signal.
func (a API) report(ctx context.Context, account store.Account, in reportForm) (store.Media, error) {
	issue, err := store.CleanIssue(in.Issue)
	if err != nil {
		return store.Media{}, plugin.ToolError{Message: err.Error()}
	}
	item, err := a.DB.ReportMedia(ctx, account.ID, in.ID, issue)
	if err == nil {
		store.MediaMarked.Publish(a.Events.Publish, account.ID, item)
	}
	return item, itemError(err)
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
	cursor, ok := store.ParseGalleryCursor(in.Cursor, false)
	if !ok {
		return none, plugin.ToolError{Message: "Invalid cursor"}
	}
	offset := 0
	if cursor != nil {
		offset = cursor.Offset
	}
	items, err := a.DB.Sets(ctx, account.ID, f, offset, limit+1)
	if err != nil {
		return none, itemError(err)
	}
	return pageOf(items, limit, func(store.GallerySet) int64 { return int64(offset + limit) }), nil
}

type setForm struct {
	Set    int64   `json:"-" path:"set" label:"set"`
	Title  *string `json:"title"`
	Notes  *string `json:"notes"`
	Pinned *bool   `json:"pinned"`
}

func (a API) updateSet(ctx context.Context, account store.Account, in setForm) (store.GallerySet, error) {
	if in.Title != nil {
		*in.Title = strings.TrimSpace(*in.Title)
		if len(*in.Title) > store.MaxTitle {
			return store.GallerySet{}, plugin.ToolError{Message: "Keep the set title within its length limit"}
		}
	}
	if in.Notes != nil {
		*in.Notes = strings.TrimSpace(*in.Notes)
		if len(*in.Notes) > store.MaxNotes {
			return store.GallerySet{}, plugin.ToolError{Message: "Keep the set notes within their length limit"}
		}
	}
	if err := a.DB.UpdateSet(ctx, account.ID, in.Set, in.Title, in.Notes, in.Pinned); err != nil {
		return store.GallerySet{}, itemError(err)
	}
	found, err := a.DB.Sets(ctx, account.ID, store.GalleryFilter{Set: in.Set}, 0, 1)
	if err == nil && len(found) == 0 {
		err = sql.ErrNoRows
	}
	if err != nil {
		return store.GallerySet{}, itemError(err)
	}
	store.SetUpdated.Publish(a.Events.Publish, account.ID, found[0])
	return found[0], nil
}
