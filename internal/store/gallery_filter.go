package store

import "slices"

// GallerySorts are the gallery orders a filter may ask for; random and variety use Seed.
var GallerySorts = []string{"", "newest", "oldest", "liked", "disliked", "random", "variety"}

// Valid reports whether a filter names known values within their limits. The comparison filter
// needs the Compare plugin, so compare says whether it is enabled.
func (f GalleryFilter) Valid(compare bool) bool {
	short := func(v string) bool { return v != "" && len(v) <= 200 }
	size := func(id string) bool {
		return slices.ContainsFunc(GallerySizes, func(band struct {
			ID       string
			Min, Max int
		}) bool {
			return band.ID == id
		})
	}
	return slices.Contains([]string{"", "image", "video"}, f.Kind) &&
		slices.Contains([]string{"", "like", "dislike", "neutral"}, f.Verdict) &&
		slices.Contains([]string{"", "pending", "reviewed"}, f.Review) && len(f.Collection) <= 128 &&
		slices.Contains(GallerySorts, f.Sort) &&
		(f.From == nil || f.Until == nil || *f.From < *f.Until) && (f.MinDuration == nil || *f.MinDuration >= 0) && (f.MaxDuration == nil || *f.MaxDuration >= 0) && len(f.Search) <= 512 && len(f.OriginRef) <= 2048 && len(f.Set) <= 256 && len(f.Seed) <= 64 &&
		len(f.Models)+len(f.LoRAs)+len(f.Tags) <= 50 && all(f.Models, short) && all(f.LoRAs, short) && all(f.Tags, short) &&
		all(f.Sizes, size) && all(f.Aspects, func(v string) bool { return GalleryAspects[v] != "" }) &&
		len(f.Origins) <= len(Origins) && all(f.Origins, func(v string) bool { return slices.Contains(Origins, v) }) &&
		(f.Comparison == "" || (f.Comparison == "compared" || f.Comparison == "standalone") && compare)
}

func all[T any](values []T, valid func(T) bool) bool {
	return !slices.ContainsFunc(values, func(v T) bool { return !valid(v) })
}
