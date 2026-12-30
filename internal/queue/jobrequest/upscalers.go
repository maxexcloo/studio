package jobrequest

import (
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// UpscaleEngine is a Radiance model that upscales, the long sides and factors it can reach, and
// whether it also upscales clips.
type UpscaleEngine struct {
	ID string `json:"id"`
	// Name is the card's name, else one read from the ID.
	Name    string `json:"name"`
	Scales  []int  `json:"scales"`
	Targets []int  `json:"targets"`
	Videos  bool   `json:"videos"`
	// MaxVideoSide is the longest side an upscaled clip may have and VideoMultiple what each of its
	// sides must be a multiple of; 0 sets no limit. Radiance upscales a clip by a whole scale only.
	MaxVideoSide  int `json:"maxVideoSide"`
	VideoMultiple int `json:"videoMultiple"`
	// Strength says whether it blends the source back in below a strength of 1.
	Strength bool `json:"strength"`
}

// UpscaleOptions are the models an account can upscale with; none while Radiance serves none.
type UpscaleOptions struct {
	Engines []UpscaleEngine `json:"engines"`
	// strength is the account's own, nil for full.
	strength *float64
}

// StrengthOn is the strength an upscale on e runs at: the one asked for, else the account's where e
// takes one; nil leaves it to Radiance, which runs at full strength.
func (o UpscaleOptions) StrengthOn(e UpscaleEngine, asked *float64) *float64 {
	if asked == nil && e.Strength {
		return o.strength
	}
	return asked
}

// Engine is the first engine that upscales an image, or a clip when video, by scale; 0 takes any.
func (o UpscaleOptions) Engine(video bool, scale int) (UpscaleEngine, bool) {
	i := slices.IndexFunc(o.Engines, func(e UpscaleEngine) bool {
		return (!video || e.Videos) && (scale == 0 || slices.Contains(e.Scales, scale))
	})
	if i < 0 {
		return UpscaleEngine{}, false
	}
	return o.Engines[i], true
}

// UpscaleOptionsFrom lists the upscalers among models, the account's catalogue, with the standard
// upscale targets.
func UpscaleOptionsFrom(ctx context.Context, db *store.Store, a accounts.Account, models []radiance.Model) (UpscaleOptions, error) {
	preferences, err := db.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return UpscaleOptions{}, err
	}
	engines := []UpscaleEngine{}
	for _, model := range models {
		if model.Capabilities.ImageUpscale {
			e := UpscaleEngine{ID: model.ID, Name: radiance.NameOfCard(ctx, db.Models, model.ID, model), Scales: model.Capabilities.UpscaleScales,
				Targets: slices.Clone(UpscaleTargets), Videos: capability.UpscalesVideo(model), Strength: model.Capabilities.UpscaleStrength}
			if e.Videos {
				e.MaxVideoSide, e.VideoMultiple = model.Capabilities.UpscaleMaxClipSide, model.Capabilities.UpscaleClipMultiple
			}
			engines = append(engines, e)
		}
	}
	// The first engine is the default: the account's chosen one, then one made for stills before
	// one that also upscales videos, which is slower on a still.
	chosen := func(e UpscaleEngine) bool {
		return preferences.UpscaleEngine != nil && e.ID == *preferences.UpscaleEngine
	}
	slices.SortStableFunc(engines, func(a, b UpscaleEngine) int {
		switch {
		case chosen(a) != chosen(b):
			if chosen(a) {
				return -1
			}
			return 1
		case a.Videos == b.Videos:
			return 0
		case b.Videos:
			return -1
		}
		return 1
	})
	return UpscaleOptions{engines, preferences.UpscaleStrength}, nil
}
