package gallery

import (
	"context"
	"errors"
	"net/url"
	"reflect"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// FilterQuery is a gallery filter as an address's query gives it.
type FilterQuery struct {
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

// MediaQuery is a gallery listing's filter with the ways it names items.
type MediaQuery struct {
	FilterQuery
	// IDs keeps each item named, in the order given, such as the media a comparison shows.
	IDs []string `json:"-" query:"id"`
	// Similar lists the items that look most like those taken together, closest first, within the filter.
	Similar    []string `json:"-" query:"similar"`
	Strictness string   `json:"-" query:"strictness"`
}

// MediaQueryOf reads a listing's query string as plugin.Handle reads its address.
func MediaQueryOf(values url.Values) MediaQuery {
	var q MediaQuery
	for _, part := range []reflect.Value{reflect.ValueOf(&q).Elem(), reflect.ValueOf(&q.FilterQuery).Elem()} {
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
func (q FilterQuery) parse() (gallery.Query, error) {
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

// ParseFilter reads an address's filter, readied to query.
func (a API) ParseFilter(ctx context.Context, account int64, in FilterQuery) (listing.GalleryFilter, error) {
	q, err := in.parse()
	if err != nil {
		return q.Filter, err
	}
	err = a.Actions.Resolve(ctx, account, &q.Filter, q.Discards)
	return q.Filter, err
}

// parse reads a listing's address.
func (q MediaQuery) parse() (gallery.Query, error) {
	out, err := q.FilterQuery.parse()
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

// listingError is Error for a listing, whose filter is refused in words of its own.
func listingError(err error) error {
	if errors.Is(err, gallery.ErrFilter) || errors.Is(err, gallery.ErrNoDiscards) {
		return errListing
	}
	return Error(err)
}
