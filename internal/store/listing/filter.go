package listing

import (
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

// GallerySorts are the gallery orders a filter may ask for; shuffle needs Seed, and best keeps its order for one.
var GallerySorts = []string{"", "newest", "oldest", "starred", "best", "shuffle"}

// Valid reports whether a filter names known values within their limits. The comparison filter
// needs the Compare plugin, so compare says whether it is enabled.
func (f GalleryFilter) Valid(compare bool) bool {
	short := func(v string) bool { return v != "" && len(v) <= 200 }
	size := func(id string) bool {
		return slices.ContainsFunc(GallerySizes, func(band GallerySize) bool {
			return band.ID == id
		})
	}
	return slices.Contains([]string{"", "image", "video", "audio"}, f.Kind) &&
		slices.Contains([]string{"", "star", "hide", "neutral", "any"}, f.Verdict) &&
		slices.Contains([]string{"", "pending", "reviewed", "archived", "any"}, f.Review) && len(f.Collection) <= 128 &&
		slices.Contains(GallerySorts, f.Sort) &&
		(f.From == nil || f.Until == nil || *f.From < *f.Until) && f.Days >= 0 && (f.MinDuration == nil || *f.MinDuration >= 0) && (f.MaxDuration == nil || *f.MaxDuration >= 0) && len(f.Search) <= 512 && len(f.OriginRef) <= 2048 && len(f.OriginRefPrefix) <= 64 && len(f.Seed) <= 64 &&
		len(f.Models)+len(f.Families)+len(f.LoRAs)+len(f.Tags)+len(f.Characters) <= 50 && all(f.Models, short) && all(f.Families, short) && all(f.LoRAs, short) && all(f.Tags, short) &&
		all(f.Characters, func(v string) bool { id, err := strconv.ParseInt(v, 10, 64); return err == nil && id > 0 }) &&
		all(f.Sizes, size) && all(f.Aspects, func(v string) bool { return GalleryAspects[v] != "" }) &&
		len(f.Origins) <= len(provenance.Origins) && all(f.Origins, func(v string) bool { return slices.Contains(provenance.Origins, v) }) &&
		(f.Comparison == "" || (f.Comparison == "compared" || f.Comparison == "standalone") && compare) &&
		(!f.Comparisons && f.ComparisonID == 0 || compare)
}

func all[T any](values []T, valid func(T) bool) bool {
	return !slices.ContainsFunc(values, func(v T) bool { return !valid(v) })
}
