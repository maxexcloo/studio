package taste

import (
	"math"
	"slices"

	"github.com/maxexcloo/studio/internal/radiance"
)

// Orientations are the shapes Likes and Dislikes name, as their stored IDs.
var Orientations = []string{"square", "landscape", "portrait"}

// Orientation is a size's shape: square within 0.9–1.1 width over height, else landscape or
// portrait, and "" for a size unknown.
func Orientation(width, height float64) string {
	if !(width > 0 && height > 0) {
		return ""
	}
	switch ratio := width / height; {
	case ratio > 1.1:
		return "landscape"
	case ratio < 0.9:
		return "portrait"
	}
	return "square"
}

// orientationNames name each orientation as people read it.
var orientationNames = map[string]string{"square": "Square", "landscape": "Landscape", "portrait": "Portrait"}

// A Tier is a resolution Likes and Dislikes name, as the composer's resolution tiers: its stored
// ID, name and pixel count.
type Tier struct {
	ID, Name string
	Pixels   float64
}

// Tiers are each kind's resolution tiers, smallest first.
var Tiers = map[string][]Tier{
	"image": {{"0.5k", "0.5K", 0.5e6}, {"1k", "1K", 1.05e6}, {"1.5k", "1.5K", 2.1e6}, {"2k", "2K", 4.2e6}},
	"video": {{"480p", "480p", 0.41e6}, {"720p", "720p", 0.92e6}, {"1080p", "1080p", 2.07e6}},
}

// Resolution is the ID of the kind's tier nearest a size's pixels, "" for a size or kind unknown.
func Resolution(kind string, width, height float64) string {
	if !(width > 0 && height > 0) {
		return ""
	}
	best, miss := "", math.Inf(1)
	for _, t := range Tiers[kind] {
		if off := math.Abs(math.Log(width * height / t.Pixels)); off < miss {
			best, miss = t.ID, off
		}
	}
	return best
}

// tierNamed is the tier with an ID, of any kind.
func tierNamed(id string) (Tier, bool) {
	for _, tiers := range Tiers {
		if i := slices.IndexFunc(tiers, func(t Tier) bool { return t.ID == id }); i >= 0 {
			return tiers[i], true
		}
	}
	return Tier{}, false
}

// TraitPairs are the broad traits Likes and Dislikes name, by stored ID, each with its opposite:
// whether a result loaded LoRAs and whether it was made on a cloud model.
var TraitPairs = map[string]string{"loras": "no-loras", "no-loras": "loras", "cloud": "local", "local": "cloud"}

var traitNames = map[string]string{"loras": "With LoRAs", "no-loras": "Without LoRAs", "cloud": "Cloud", "local": "Local"}

// Traits are the broad traits of a result made on model with loras.
func Traits(model string, loras []string) []string {
	out := []string{"no-loras", "local"}
	if len(loras) > 0 {
		out[0] = "loras"
	}
	if radiance.CloudModel(model) {
		out[1] = "cloud"
	}
	return out
}
