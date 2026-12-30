// Package preparing is what Library adds to a job. When it is asked for, its model's defaults go beneath its own
// settings, held to what the model's card takes, and an account is refused a model or LoRA it may not use.
// Just before it runs, its model's guide and its LoRAs add their negatives and trigger words, which are for
// the model that makes the picture or clip rather than one that writes.
package preparing

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Service prepares jobs.
type Service struct{ *core.Service }

func New(c *core.Service) *Service { return &Service{c} }

// Prepare fills in the model's defaults beneath the supplied settings.
func (s *Service) Prepare(ctx context.Context, account accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	e, err := records.Get(ctx, s.Store, 0, records.ModelKind, job.Model)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil {
		if e.Uncensored && !account.Access.Features["uncensoredModels"] {
			return accounts.ErrModelAccess
		}
		var settings modelrecords.Data
		if err := json.Unmarshal(e.Data, &settings); err != nil {
			return err
		}
		if settings.Kind == job.Route() {
			for key, value := range settings.Defaults {
				// A video's target frames it, which Radiance refuses beside a size.
				if _, set := params[key]; !set && (key != "size" || params["target"] == nil) {
					params[key] = value
				}
			}
		}
	}
	if named := provenance.LoRAsOf(params); len(named) > 0 {
		restricted, err := loras.Restricted(ctx, s.Store, account)
		if err != nil {
			return err
		}
		for _, lora := range named {
			if restricted[lora.Name] {
				return failures.FieldError{Field: "request.loras", Err: accounts.FeatureError("uncensoredModels")}
			}
		}
	}
	if route := job.Route(); route == "image" || route == "video" {
		return s.holdSteps(ctx, account, job.Model, route, params)
	}
	return nil
}

// holdSteps holds a model's steps to its card: a fixed schedule runs the one count, which the job
// omits, and a card's maximum caps the steps. A card that says neither leaves them as they are.
func (s *Service) holdSteps(ctx context.Context, account accounts.Account, model, route string, params map[string]json.RawMessage) error {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, account)
	if err != nil {
		return err
	}
	for _, m := range models {
		if m.ID != model {
			continue
		}
		fixed, most := m.Capabilities.ImageFixedSteps, 0
		if route == "video" {
			fixed, most = m.Capabilities.VideoFixedSteps, m.Capabilities.VideoMaxSteps
		}
		var steps int
		_ = json.Unmarshal(params["num_inference_steps"], &steps)
		switch {
		case fixed > 0:
			delete(params, "num_inference_steps")
		case most > 0 && steps > most:
			params["num_inference_steps"], _ = json.Marshal(most)
		}
	}
	return nil
}
