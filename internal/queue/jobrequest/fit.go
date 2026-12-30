// Package jobrequest is what a job asks for: who asked, and its settings, references, mask, parts and
// size, fitted to its model's card. It also builds the requests that run gallery items again (Reuser)
// and lists the upscalers an account can use (UpscaleOptions).
package jobrequest

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Fitter fits a job's request to its model, reading the media it names and the last card Radiance
// listed for the model.
type Fitter struct {
	db    *store.Store
	files *media.Files
}

func NewFitter(db *store.Store, files *media.Files) Fitter { return Fitter{db, files} }

// Fit checks a job's references, mask, size and length against its model's card, and settles what the
// card decides: sized says whether the request named its size, and batchImages how many images it is
// admitted with, which may draft it.
func (f Fitter) Fit(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage, sized bool, batchImages int) error {
	ctx, err := withKnownCard(ctx, f.db, job.Model)
	if err != nil {
		return err
	}
	if err := f.validateReferences(ctx, a.ID, *job); err != nil {
		return failures.FieldError{Field: "request.references", Err: err}
	}
	if err := f.fitSpoken(ctx, a.ID, *job, params); err != nil {
		return failures.FieldError{Field: "request.references", Err: err}
	}
	if err := f.validateMask(ctx, a.ID, *job, params); err != nil {
		return failures.FieldError{Field: "request.mask", Err: err}
	}
	if err := f.liftSize(ctx, *job, params, sized); err != nil {
		return failures.FieldError{Field: "request.size", Err: err}
	}
	if err := f.applyDraftSize(ctx, a, job, params, batchImages); err != nil {
		return err
	}
	if err := f.fitSize(ctx, *job, params); err != nil {
		return failures.FieldError{Field: "request.size", Err: err}
	}
	if err := f.fitBackground(ctx, *job, params); err != nil {
		return err
	}
	if err := f.dropLoRAs(ctx, job, params); err != nil {
		return err
	}
	if err := f.checkSeconds(ctx, *job, params); err != nil {
		return failures.FieldError{Field: "request.seconds", Err: err}
	}
	return nil
}

type cardCacheKey struct{}

type cachedCard struct {
	model string
	card  radiance.Model
	seen  bool
}

// withKnownCard caches one model's capabilities on ctx so Fit and WithReferences read it once.
func withKnownCard(ctx context.Context, db *store.Store, model string) (context.Context, error) {
	if cached, ok := ctx.Value(cardCacheKey{}).(cachedCard); ok && cached.model == model {
		return ctx, nil
	}
	card, seen, err := KnownCard(ctx, db, model)
	if err != nil {
		return ctx, err
	}
	return context.WithValue(ctx, cardCacheKey{}, cachedCard{model: model, card: card, seen: seen}), nil
}

// KnownCard reads the model's last card Radiance listed, and whether Studio has seen one.
func KnownCard(ctx context.Context, db *store.Store, model string) (radiance.Model, bool, error) {
	if cached, ok := ctx.Value(cardCacheKey{}).(cachedCard); ok && cached.model == model {
		return cached.card, cached.seen, nil
	}
	var card radiance.Model
	raw, minPixels, seen, err := db.Models.ModelCapability(ctx, model)
	if err != nil || !seen {
		return card, false, err
	}
	card.Metadata.MinPixels = minPixels
	return card, true, json.Unmarshal(raw, &card.Capabilities)
}

// fitBackground drops a transparent background from an image job whose model's card doesn't say
// it makes one, since Radiance refuses it on an opaque model.
func (f Fitter) fitBackground(ctx context.Context, job jobs.Job, params map[string]json.RawMessage) error {
	var background string
	if job.Route() != "image" || json.Unmarshal(params["background"], &background) != nil || background != "transparent" {
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err == nil && !card.Capabilities.ImageTransparent {
		delete(params, "background")
	}
	return err
}

// dropLoRAs leaves out the LoRAs of a job whose model's card says it applies none, which Radiance
// would refuse; the composer shows them as unavailable on it.
func (f Fitter) dropLoRAs(ctx context.Context, job *jobs.Job, params map[string]json.RawMessage) error {
	if params["lora"] == nil && params["loras"] == nil {
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err == nil && card.NoLoRAs() {
		delete(params, "lora")
		delete(params, "loras")
		job.LoRATriggers = nil
	}
	return err
}

func Params(raw json.RawMessage) map[string]json.RawMessage {
	params := map[string]json.RawMessage{}
	_ = json.Unmarshal(raw, &params)
	return params
}
