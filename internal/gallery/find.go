package gallery

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/listing"
)

// NameError is a name, given for a kind of record, that none of the account's has.
type NameError struct{ Kind, Name string }

func (e NameError) Error() string { return "no " + e.Kind + " is named " + e.Name }

// ViewError is a saved view whose collection has since been deleted.
type ViewError struct{ View string }

func (e ViewError) Error() string { return "the collection " + e.View + " was saved in is deleted" }

// Search is a filter in a person's words, which name a view and a collection and give whole days.
type Search struct {
	// Filter is what is asked for on top of the view: what it leaves empty stays as the view has it.
	Filter listing.GalleryFilter
	// View and Collection are names, in any case.
	View, Collection string
	// From and Until are days as YYYY-MM-DD in Zone, the last one included.
	From, Until string
	Zone        *time.Location
}

// Filter is the filter a search describes, among the account's saved views and collections.
func (a Actions) Filter(s Search, views []listing.View, collections []listing.Collection) (listing.GalleryFilter, error) {
	var f listing.GalleryFilter
	if s.View != "" {
		view, found := ViewNamed(views, s.View)
		if !found || json.Unmarshal(view.Filters, &f) != nil {
			return f, NameError{"saved view", s.View}
		}
	}
	overlay(&f, s.Filter)
	if s.Collection != "" {
		c, found := CollectionNamed(collections, s.Collection)
		if !found {
			return f, NameError{"collection", s.Collection}
		}
		f.Collection = c.ID
	}
	// Until runs to the end of its day, the next one's start.
	for i, value := range []string{s.From, s.Until} {
		if value == "" {
			continue
		}
		day, err := time.ParseInLocation(time.DateOnly, value, s.Zone)
		if err != nil {
			return f, ErrDay
		}
		ms := day.AddDate(0, 0, i).UnixMilli()
		*[]**int64{&f.From, &f.Until}[i] = &ms
	}
	if f.Collection != "" && !slices.ContainsFunc(collections, func(c listing.Collection) bool { return c.ID == f.Collection }) {
		return f, ViewError{s.View}
	}
	if !a.Valid(f) {
		return f, ErrFilter
	}
	return f, nil
}

// overlay puts each field that over sets, and each list it holds any of, in place of f's.
func overlay(f *listing.GalleryFilter, over listing.GalleryFilter) {
	to := reflect.ValueOf(f).Elem()
	for field, value := range reflect.ValueOf(over).Fields() {
		if !field.IsExported() || value.IsZero() || value.Kind() == reflect.Slice && value.Len() == 0 {
			continue
		}
		to.FieldByIndex(field.Index).Set(value)
	}
}

// Query is a listing as asked for: a filter, with the ways it names items.
type Query struct {
	Filter listing.GalleryFilter
	// Discards lists what Dream's deck discarded in place of the gallery.
	Discards bool
	// IDs keeps each item named, in the order given.
	IDs []int64
	// Similar lists the items that look most like these taken together, closest first; Strictness is
	// as Alike takes it.
	Similar    []int64
	Strictness string
}

// Listing is a query readied to list.
type Listing struct {
	Filter listing.GalleryFilter
	// Empty means similar found nothing alike, which lists nothing rather than everything.
	Empty bool
	// Pending means an item similar was asked of has no vector yet.
	Pending bool
}

// Listing checks a query and readies it to list.
func (a Actions) Listing(ctx context.Context, account int64, q Query) (Listing, error) {
	l := Listing{Filter: q.Filter}
	f := &l.Filter
	if err := a.Resolve(ctx, account, f, q.Discards); err != nil {
		return l, err
	}
	f.IDs = append(f.IDs, q.IDs...)
	// Similar's ranking narrows the gallery, so only IDs asked for by name are chosen.
	f.Chosen = len(f.IDs) > 0
	if len(q.Similar) == 0 {
		// Items asked for by ID keep their order, as Similar's do.
		f.Ranked = len(q.IDs) == 0 && listing.Ranks(f.Search)
		return l, nil
	}
	var err error
	l.Pending, err = a.Alike(ctx, account, f, q.Similar, q.Strictness)
	l.Empty = len(f.IDs) == 0
	return l, err
}

// Select is the ID of every item a query lists, as Matching narrows them.
func (a Actions) Select(ctx context.Context, account int64, q Query, upTo int64, except []int64) ([]int64, error) {
	l, err := a.Listing(ctx, account, q)
	if err != nil || l.Empty {
		return nil, err
	}
	return a.Matching(ctx, account, l.Filter, upTo, except)
}

// FindCollection finds one of the account's collections by its name in any case.
func (a Actions) FindCollection(ctx context.Context, account int64, name string) (listing.Collection, error) {
	collections, err := a.DB.Listing.Collections(ctx, account)
	if err != nil {
		return listing.Collection{}, err
	}
	found, ok := CollectionNamed(collections, strings.TrimSpace(name))
	if !ok {
		return found, NameError{"collection", name}
	}
	return found, nil
}

// FindView finds one of the account's saved views by its name in any case.
func (a Actions) FindView(ctx context.Context, account int64, name string) (listing.View, error) {
	views, err := a.DB.Listing.Views(ctx, account)
	if err != nil {
		return listing.View{}, err
	}
	found, ok := ViewNamed(views, strings.TrimSpace(name))
	if !ok {
		return found, NameError{"saved view", name}
	}
	return found, nil
}
