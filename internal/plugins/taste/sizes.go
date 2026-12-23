package taste

import (
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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

// Resolution is the ID of the gallery's Size band holding a size's long edge, so a resolution
// Likes and Dislikes name holds what the gallery's Size filter lists under it; "" for a size unknown.
func Resolution(width, height float64) string {
	if !(width > 0 && height > 0) {
		return ""
	}
	edge := int(max(width, height))
	for _, band := range store.GallerySizes {
		if edge <= band.Max {
			return band.ID
		}
	}
	return ""
}

// resolutionName is a band's name as the gallery's Size filter reads, "" for an ID that is none.
func resolutionName(id string) string {
	for _, band := range store.GallerySizes {
		if band.ID == id {
			return band.Label
		}
	}
	return ""
}

// TraitPairs are the broad traits Likes and Dislikes name, by stored ID, each with its opposite:
// whether a result loaded LoRAs, whether it was made on a cloud model, and whether its model is
// one marked uncensored and a fast one.
var TraitPairs = map[string]string{"loras": "no-loras", "no-loras": "loras", "cloud": "local", "local": "cloud",
	"uncensored": "censored", "censored": "uncensored", "fast": "slow", "slow": "fast"}

var traitNames = map[string]string{"loras": "With LoRAs", "no-loras": "Without LoRAs", "cloud": "Cloud", "local": "Local",
	"uncensored": "From uncensored models", "censored": "From censored models", "fast": "From fast models", "slow": "From slow models"}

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
