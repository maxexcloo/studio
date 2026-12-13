package store

import (
	"context"
	"errors"
	"slices"
	"strings"
)

// Provider is where a kind of media is made: on Radiance or in the cloud.
type Provider string

const (
	ProviderCloud    Provider = "cloud"
	ProviderRadiance Provider = "radiance"
)

// WorkDefaults are Settings › Defaults: each kind's default model, where Dream runs for
// every account and the starting video length, Dream's too (0 for each model's own). Blank models
// leave the choice to the client.
type WorkDefaults struct {
	ImageModel         string   `json:"imageModel"`
	VideoModel         string   `json:"videoModel"`
	EditModel          string   `json:"editModel"`
	TextModel          string   `json:"textModel"`
	DreamImageProvider Provider `json:"dreamImageProvider"`
	DreamVideoProvider Provider `json:"dreamVideoProvider"`
	VideoSeconds       int      `json:"videoSeconds"`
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
	return WorkDefaults{DreamImageProvider: ProviderRadiance, DreamVideoProvider: ProviderRadiance}
}

// Work reads Settings › Defaults and its version.
func (s *Store) Work(ctx context.Context) (WorkDefaults, int64, error) {
	work := DefaultWork()
	version, err := s.Setting(ctx, "work", &work)
	return work, version, err
}

// DreamProvider is where Dream makes kind ("image" or "video").
func (w WorkDefaults) DreamProvider(kind string) Provider {
	if kind == "video" {
		return w.DreamVideoProvider
	}
	return w.DreamImageProvider
}

// For is the defaults an account sees: its own image, edit and video models over these.
func (w WorkDefaults) For(p Preferences) WorkDefaults {
	own := func(mine *string, studio string) string {
		if mine != nil && *mine != "" {
			return *mine
		}
		return studio
	}
	w.EditModel, w.ImageModel, w.VideoModel = own(p.EditModel, w.EditModel), own(p.ImageModel, w.ImageModel), own(p.VideoModel, w.VideoModel)
	return w
}

// Valid reports whether the defaults name trimmed model IDs, a Dream provider and a known length.
func (w WorkDefaults) Valid() bool {
	models := []string{w.ImageModel, w.VideoModel, w.EditModel, w.TextModel}
	providers := []Provider{ProviderRadiance, ProviderCloud}
	return !slices.ContainsFunc(models, func(m string) bool { return len(m) > 256 || strings.TrimSpace(m) != m }) &&
		slices.Contains(providers, w.DreamImageProvider) && slices.Contains(providers, w.DreamVideoProvider) &&
		slices.Contains([]int{0, 5, 8, 10, 15}, w.VideoSeconds)
}
