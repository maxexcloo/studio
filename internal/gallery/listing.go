package gallery

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// Valid reports whether a filter names known values, with the plugins they need on.
func (a Actions) Valid(f listing.GalleryFilter) bool { return f.Valid(a.Compare) }

// Resolve checks a filter and readies it to query: the models its families hold and, with discards,
// what Dream's deck discarded in place of the gallery.
func (a Actions) Resolve(ctx context.Context, account int64, f *listing.GalleryFilter, discards bool) error {
	if !a.Valid(*f) {
		return ErrFilter
	}
	a.applyFamilies(ctx, f)
	if !discards {
		return nil
	}
	if a.Discarded == nil {
		return ErrNoDiscards
	}
	return a.Discarded(ctx, account, f)
}

// applyFamilies finds the models a filter's families hold, reading the families only for one that
// names some.
func (a Actions) applyFamilies(ctx context.Context, f *listing.GalleryFilter) {
	if len(f.Families) > 0 {
		a.Families(ctx).Apply(f)
	}
}

// Alike narrows a filter to what looks most like some of the account's items taken together,
// closest first; strictness is close, similar (the default) or loose. A filter it leaves without IDs
// matches nothing, not everything, and pending says that is because an item has no vector yet.
func (a Actions) Alike(ctx context.Context, account int64, f *listing.GalleryFilter, to []int64, strictness string) (pending bool, err error) {
	if len(to) > MaxSimilar {
		return false, ErrTooManySimilar
	}
	for _, id := range to {
		if _, err := a.DB.Items.Media(ctx, account, id); err != nil {
			return false, err
		}
	}
	strictness = cmp.Or(strictness, "similar")
	if Strictness[strictness] == 0 {
		return false, ErrStrictness
	}
	f.IDs, pending, err = a.Models.Similar(ctx, account, to, strictness)
	if errors.Is(err, ErrOff) {
		return false, ErrNoSimilar
	}
	return pending, err
}

// Page is up to limit of the items a resolved filter keeps, from a cursor, with the next page's.
func (a Actions) Page(ctx context.Context, account int64, f listing.GalleryFilter, cursor string, limit int) (items []items.Media, next string, err error) {
	chronological := f.Chronological()
	from, ok := listing.ParseGalleryCursor(cursor, chronological)
	if !ok {
		return nil, "", ErrCursor
	}
	items, err = a.DB.Listing.Gallery(ctx, account, f, from, limit+1)
	if err != nil {
		return nil, "", err
	}
	if len(items) > limit {
		items = items[:limit]
		next = listing.NextGalleryCursor(items[limit-1], from, limit, chronological)
	}
	return items, next, nil
}

// Sets is up to limit of the result sets with an item a resolved filter keeps, from a cursor, with
// the next page's.
func (a Actions) Sets(ctx context.Context, account int64, f listing.GalleryFilter, cursor string, limit int) (sets []items.GallerySet, next string, err error) {
	from, ok := listing.ParseGalleryCursor(cursor, false)
	if !ok {
		return nil, "", ErrCursor
	}
	offset := 0
	if from != nil {
		offset = from.Offset
	}
	sets, err = a.DB.Listing.Sets(ctx, account, f, offset, limit+1)
	if err != nil {
		return nil, "", err
	}
	if len(sets) > limit {
		sets, next = sets[:limit], strconv.Itoa(offset+limit)
	}
	return sets, next, nil
}

// Matching is the ID of every item a resolved filter keeps, up to the ID upTo when that is set and
// less those in except.
func (a Actions) Matching(ctx context.Context, account int64, f listing.GalleryFilter, upTo int64, except []int64) ([]int64, error) {
	ids, err := a.DB.Listing.GalleryIDs(ctx, account, f)
	return slices.DeleteFunc(ids, func(id int64) bool {
		return upTo > 0 && id > upTo || slices.Contains(except, id)
	}), err
}

// Timeline counts the items a resolved filter keeps by day, month or year in a time zone.
func (a Actions) Timeline(ctx context.Context, account int64, f listing.GalleryFilter, zone *time.Location, period string) ([]listing.GalleryPeriod, error) {
	if !listing.ValidPeriod(period) || !listing.ChronologicalSort(f.Sort) {
		return nil, ErrTimeline
	}
	return a.DB.Listing.Timeline(ctx, account, f, zone, period)
}

// Counts is how many items each page of a kind's gallery holds.
func (a Actions) Counts(ctx context.Context, account int64, kind string) (listing.GalleryCounts, error) {
	if kind != "image" && kind != "video" && kind != "audio" {
		return listing.GalleryCounts{}, ErrKind
	}
	counts, err := a.DB.Listing.CountPages(ctx, account, kind)
	if err == nil {
		counts.Best, err = a.Models.RanksBest(ctx, account)
	}
	return counts, err
}

// Facets counts the values each filter could take among the items a resolved filter keeps.
func (a Actions) Facets(ctx context.Context, account int64, f listing.GalleryFilter) (listing.GalleryFacets, error) {
	facets, err := a.DB.Listing.Facets(ctx, account, f)
	if err != nil {
		return listing.GalleryFacets{}, err
	}
	familySource := facets.Models
	if len(f.Families) > 0 {
		without := f
		without.Families, without.FamilyModels, without.FamilyPrefixes = nil, nil, nil
		if wider, err := a.DB.Listing.Facets(ctx, account, without); err == nil {
			familySource = wider.Models
		}
	}
	facets.Families = familyFacets(familySource, a.Families(ctx), f.Families)
	// A model no record names, as one since gone, reads as words rather than as its ID or file name,
	// each model of a value the old app stored several in by its own name.
	facets.Models = slices.Clone(facets.Models)
	if len(facets.Models) > 0 {
		nameOf := radiance.ModelNamer(ctx, a.DB.Models)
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
func familyFacets(models []listing.FacetValue, families Families, chosen []string) []listing.FacetValue {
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
	out := make([]listing.FacetValue, 0, len(byLabel))
	for _, fam := range families.Distinct(slices.Sorted(maps.Keys(counts)), chosen) {
		label := families.Label(fam)
		out = append(out, listing.FacetValue{Value: fam, Count: byLabel[label], Label: label})
	}
	slices.SortFunc(out, func(a, b listing.FacetValue) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
	})
	return out
}
