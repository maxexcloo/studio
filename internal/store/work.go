package store

import (
	"errors"
	"slices"
	"strings"
)

// ErrWorkDefaults explains what Where Work Runs accepts.
var ErrWorkDefaults = errors.New("Choose model IDs, local or cloud for Dream, and a video length of 0, 5, 8, 10 or 15 seconds")

// Valid reports whether the defaults name trimmed model IDs, a Dream backend and a known length.
func (w WorkDefaults) Valid() bool {
	models := []string{w.ImageModel, w.VideoModel, w.EditModel, w.TextModel}
	return !slices.ContainsFunc(models, func(m string) bool { return len(m) > 256 || strings.TrimSpace(m) != m }) &&
		slices.Contains([]string{"local", "cloud"}, w.DreamImageBackend) && slices.Contains([]string{"local", "cloud"}, w.DreamVideoBackend) &&
		slices.Contains([]int{0, 5, 8, 10, 15}, w.VideoSeconds)
}
