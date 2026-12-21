package taste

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
