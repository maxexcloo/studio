package queue

import (
	"context"
	"encoding/json"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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

// CatalogueProvider is the provider of upscales, which reads the models the account may use.
type CatalogueProvider interface {
	Catalogue(context.Context, store.Account) ([]radiance.Model, error)
}

// UpscaleOptions lists the upscalers on the account's catalogue with the standard upscale targets.
func (q *Queue) UpscaleOptions(ctx context.Context, a store.Account) (UpscaleOptions, error) {
	models, err := q.providers["upscale"].(CatalogueProvider).Catalogue(ctx, a)
	if err != nil {
		return UpscaleOptions{}, err
	}
	preferences, err := q.db.Preferences(ctx, a.ID)
	if err != nil {
		return UpscaleOptions{}, err
	}
	engines := []UpscaleEngine{}
	for _, model := range models {
		if model.Capabilities.ImageUpscale {
			e := UpscaleEngine{ID: model.ID, Name: radiance.NameOfCard(ctx, q.db, model.ID, model), Scales: model.Capabilities.UpscaleScales,
				Targets: slices.Clone(jobrequest.UpscaleTargets), Videos: capability.UpscalesVideo(model), Strength: model.Capabilities.UpscaleStrength}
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

// upscaleAfter queues an upscale of each image a finished job made, the second half of a draft
// then upscale: with the model, size and strength the job chose, else
// the account's first upscaler at 2× and its strength.
func (q *Queue) upscaleAfter(job store.Job) {
	if job.Route() != "image" {
		return
	}
	ctx := context.WithoutCancel(q.ctx)
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		slog.Error("find the account to upscale for", "job", job.ID, "error", err)
		return
	}
	size, err := jobrequest.AfterSize(job.UpscaleAfter.Size)
	if err != nil {
		slog.Error("upscale after a draft", "job", job.ID, "error", err)
		return
	}
	// A target needs whichever scale reaches it, so any upscaler may do.
	scale := size.Factor()
	if size.Target != 0 {
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	engine, ok := options.Engine(false, scale)
	if i := slices.IndexFunc(options.Engines, func(e UpscaleEngine) bool { return e.ID == job.UpscaleAfter.Model }); i >= 0 {
		engine, ok = options.Engines[i], true
	}
	if err != nil || !ok {
		slog.Warn("upscale after a draft", "job", job.ID, "engines", len(options.Engines), "error", err)
		return
	}
	if engine.Strength {
		size.Strength = options.StrengthOn(engine, job.UpscaleAfter.Strength)
	}
	request, _ := json.Marshal(size)
	for _, id := range job.ResultIDs {
		_, err := q.Admit(ctx, a, store.Job{Kind: "upscale", Model: engine.ID, Request: request, ParentID: &id})
		if err != nil {
			slog.Error("upscale after a draft", "job", job.ID, "media", id, "error", err)
		}
	}
}

// UpscaleIdle queues an upscale of item to size, as jobrequest.AfterSize reads it, as Dream's work under ref. It
// reports false for an item already that large, or that no upscaler takes.
func (q *Queue) UpscaleIdle(ctx context.Context, a store.Account, item store.Media, size, ref string) (bool, error) {
	request, err := jobrequest.AfterSize(size)
	if err != nil {
		return false, err
	}
	scale := request.Factor()
	if request.Target != 0 {
		if request.Target <= max(item.Width, item.Height) {
			return false, nil
		}
		// A target needs whichever scale reaches it, so any upscaler may do.
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	if err != nil {
		return false, err
	}
	engine, ok := options.Engine(item.Kind == "video", scale)
	if !ok {
		return false, nil
	}
	request.Strength = options.StrengthOn(engine, nil)
	body, _ := json.Marshal(request)
	_, err = q.Admit(ctx, a, store.Job{Kind: "upscale", Model: engine.ID, Request: body, ParentID: &item.ID, Origin: store.UpgradeOrigin.Kind, OriginRef: ref})
	return err == nil, err
}
