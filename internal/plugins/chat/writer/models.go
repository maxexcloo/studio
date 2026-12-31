package writer

import (
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// writerModel is the model that writes a chat's prompts: the one the chat is on, which goes before
// every default. The ctx returned keeps it even while it isn't loaded.
func (s *Service) writerModel(ctx context.Context, a accounts.Account, conversationModel string) (context.Context, string) {
	return assistant.Kept(choosing.WithAccount(ctx, a)), conversationModel
}

// choreModel picks a low-cost model for Chat's mechanical chores (summaries and run naming) instead of
// spending a frontier conversation model's tokens: a Radiance conversation model itself, already
// open, else for an account that prefers uncensored versions the Background Text model's, else a free
// idle Radiance chat model, else the Background Text model, else the conversation's. The ctx returned
// says why it was chosen.
func (s *Service) choreModel(ctx context.Context, a accounts.Account, conversationModel string) (context.Context, string) {
	ctx = choosing.WithAccount(ctx, a)
	if !modelnames.IsCloud(conversationModel) {
		return assistant.Kept(ctx), conversationModel
	}
	if own := s.OwnWriter(radiance.WithBackground(ctx), a); own.ID != "" {
		return asking.Because(ctx, own.ID, own.Why), own.Named()
	}
	if s.Radiance != nil {
		if models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a); err == nil {
			if resident, ok := radiance.ResidentChat(models, ""); ok {
				if fleet, ferr := s.Radiance.FleetLoad(ctx); ferr == nil {
					busy := slices.ContainsFunc(fleet.Models, func(m radiance.FleetModel) bool {
						return !m.Adapter && (m.InFlight > 0 || m.Waiting > 0 || m.State == "loading")
					})
					if !busy {
						return asking.Because(ctx, resident, statistics.ReasonIdle), resident
					}
				}
			}
		}
	}
	if s.Assistant != nil {
		model, away := s.Assistant.For(radiance.WithBackground(ctx))
		if model != "" && (!modelnames.IsCloud(model) || !s.Assistant.CloudOut(ctx)) {
			if _, err := s.Model(ctx, a, model); err == nil {
				why := statistics.ReasonDefault
				if away {
					why = statistics.ReasonAway
				}
				return asking.Because(ctx, model, why), s.Assistant.Named(radiance.WithBackground(ctx), model)
			}
		}
	}
	return ctx, conversationModel
}
