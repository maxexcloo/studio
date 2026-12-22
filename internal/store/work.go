package store

import (
	"context"
	"fmt"
	"slices"
	"strings"
)

// Provider is where a kind of media is made: on Radiance or in the cloud.
type Provider string

const (
	ProviderCloud    Provider = "cloud"
	ProviderRadiance Provider = "radiance"
)

// WorkDefaults are Settings › Models: each kind's default model, where Dream runs for
// every account, the starting image count (0 for one) and the starting video length, Dream's
// too (0 for each model's own). Blank models leave the choice to the client.
type WorkDefaults struct {
	ImageModel         string   `json:"imageModel"`
	VideoModel         string   `json:"videoModel"`
	TextModel          string   `json:"textModel"`
	DreamImageProvider Provider `json:"dreamImageProvider"`
	DreamVideoProvider Provider `json:"dreamVideoProvider"`
	ImageCount         int      `json:"imageCount"`
	VideoSeconds       int      `json:"videoSeconds"`
}

// SavedWork is Settings › Models as an administrator saved it, with the version a later save names.
type SavedWork struct {
	Work    WorkDefaults `json:"work"`
	Version int64        `json:"version"`
}

// MaxImageCount is the most images one run makes; the queue splits it into Radiance's batches.
const MaxImageCount = 100

// MaxVideoSeconds bounds a chosen video length; the model's card says which lengths it makes.
const MaxVideoSeconds = 60

// ErrWorkDefaults explains what Settings › Models accepts.
var ErrWorkDefaults = fmt.Errorf("Choose model IDs, radiance or cloud for Dream, an image count of 0 to %d, and a video length of 0 to %d seconds", MaxImageCount, MaxVideoSeconds)

// DefaultWork is Settings › Models before an administrator saves it: Dream runs on Radiance.
func DefaultWork() WorkDefaults {
	return WorkDefaults{DreamImageProvider: ProviderRadiance, DreamVideoProvider: ProviderRadiance}
}

// Work reads Settings › Models and its version.
func (s *Store) Work(ctx context.Context) (WorkDefaults, int64, error) {
	work := DefaultWork()
	version, err := s.Setting(ctx, "work", &work)
	return work, version, err
}

// ImageCount is how many images a request that names no count makes for the account: its
// Settings › Models count, else one.
func (s *Store) ImageCount(ctx context.Context, account int64) (int, error) {
	work, _, err := s.Work(ctx)
	if err != nil {
		return 0, err
	}
	prefs, err := s.Preferences(ctx, account)
	if err != nil {
		return 0, err
	}
	return max(1, work.For(prefs).ImageCount), nil
}

// DreamProvider is where Dream makes kind ("image" or "video").
func (w WorkDefaults) DreamProvider(kind string) Provider {
	if kind == "video" {
		return w.DreamVideoProvider
	}
	return w.DreamImageProvider
}

// WorkOverrides are an account's own values for the fields of WorkDefaults that suit one
// account, and the Edit menu's own model; unset, blank or 0 takes Settings › Models.
type WorkOverrides struct {
	EditModel    *string `json:"editModel,omitempty" tool:"Own model ID for image edits, as the Edit menu picks it; empty suits each image."`
	ImageCount   *int    `json:"imageCount,omitempty" tool:"Own starting image count; 0 takes Studio's."`
	ImageModel   *string `json:"imageModel,omitempty" tool:"Own default image model ID."`
	TextModel    *string `json:"textModel,omitempty" tool:"Own default chat model ID for prompt writing."`
	VideoModel   *string `json:"videoModel,omitempty" tool:"Own default video model ID."`
	VideoSeconds *int    `json:"videoSeconds,omitempty" tool:"Own starting video length in seconds; 0 takes Studio's."`
}

// For is the defaults an account sees: its own overrides over these.
func (w WorkDefaults) For(p Preferences) WorkDefaults {
	for mine, studio := range map[*string]*string{p.ImageModel: &w.ImageModel, p.TextModel: &w.TextModel, p.VideoModel: &w.VideoModel} {
		if mine != nil && *mine != "" {
			*studio = *mine
		}
	}
	for mine, studio := range map[*int]*int{p.ImageCount: &w.ImageCount, p.VideoSeconds: &w.VideoSeconds} {
		if mine != nil && *mine != 0 {
			*studio = *mine
		}
	}
	return w
}

// Valid reports whether the overrides name trimmed model IDs and a known count and length.
func (o WorkOverrides) Valid() bool {
	return validModel(deref(o.EditModel)) && WorkDefaults{ImageModel: deref(o.ImageModel), TextModel: deref(o.TextModel),
		VideoModel: deref(o.VideoModel), ImageCount: deref(o.ImageCount), VideoSeconds: deref(o.VideoSeconds),
		DreamImageProvider: ProviderRadiance, DreamVideoProvider: ProviderRadiance}.Valid()
}

func validModel(m string) bool { return len(m) <= 256 && strings.TrimSpace(m) == m }

func deref[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return v
}

// Valid reports whether the defaults name trimmed model IDs, a Dream provider, a count of 0 to MaxImageCount and a length of 0 to MaxVideoSeconds.
func (w WorkDefaults) Valid() bool {
	models := []string{w.ImageModel, w.VideoModel, w.TextModel}
	providers := []Provider{ProviderRadiance, ProviderCloud}
	return !slices.ContainsFunc(models, func(m string) bool { return !validModel(m) }) &&
		slices.Contains(providers, w.DreamImageProvider) && slices.Contains(providers, w.DreamVideoProvider) &&
		w.ImageCount >= 0 && w.ImageCount <= MaxImageCount && w.VideoSeconds >= 0 && w.VideoSeconds <= MaxVideoSeconds
}
