package store

import (
	"context"
	"errors"
	"slices"
	"strings"
)

// Backend is where Dream makes a kind of media.
type Backend string

const (
	BackendCloud    Backend = "cloud"
	BackendRadiance Backend = "radiance"
)

// WorkDefaults are Settings › Defaults: each kind's default model, where Dream runs for
// every account and the starting video length, Dream's too (0 for each model's own). Blank models
// leave the choice to the client.
type WorkDefaults struct {
	ImageModel        string  `json:"imageModel"`
	VideoModel        string  `json:"videoModel"`
	EditModel         string  `json:"editModel"`
	TextModel         string  `json:"textModel"`
	DreamImageBackend Backend `json:"dreamImageBackend"`
	DreamVideoBackend Backend `json:"dreamVideoBackend"`
	VideoSeconds      int     `json:"videoSeconds"`
}

// SavedWork is Settings › Defaults as an administrator saved it, with the version a later save names.
type SavedWork struct {
	Work    WorkDefaults `json:"work"`
	Version int64        `json:"version"`
}

// ErrWorkDefaults explains what Settings › Defaults accepts.
var ErrWorkDefaults = errors.New("Choose model IDs, radiance or cloud for Dream, and a video length of 0, 5, 8, 10 or 15 seconds")

// DefaultWork is Settings › Defaults before an administrator saves it: Dream runs on Radiance.
func DefaultWork() WorkDefaults {
	return WorkDefaults{DreamImageBackend: BackendRadiance, DreamVideoBackend: BackendRadiance}
}

// Work reads Settings › Defaults and its version.
func (s *Store) Work(ctx context.Context) (WorkDefaults, int64, error) {
	work := DefaultWork()
	version, err := s.Setting(ctx, "work", &work)
	return work, version, err
}

// DreamBackend is where Dream makes kind ("image" or "video").
func (w WorkDefaults) DreamBackend(kind string) Backend {
	if kind == "video" {
		return w.DreamVideoBackend
	}
	return w.DreamImageBackend
}

// Valid reports whether the defaults name trimmed model IDs, a Dream backend and a known length.
func (w WorkDefaults) Valid() bool {
	models := []string{w.ImageModel, w.VideoModel, w.EditModel, w.TextModel}
	backends := []Backend{BackendRadiance, BackendCloud}
	return !slices.ContainsFunc(models, func(m string) bool { return len(m) > 256 || strings.TrimSpace(m) != m }) &&
		slices.Contains(backends, w.DreamImageBackend) && slices.Contains(backends, w.DreamVideoBackend) &&
		slices.Contains([]int{0, 5, 8, 10, 15}, w.VideoSeconds)
}
