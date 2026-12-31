package choosing

import (
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Chore picks a low-cost model for a chat's mechanical chores (summaries and run naming) instead of
// spending a frontier conversation model's tokens: a Radiance conversation model itself, already
// open, else for an account that prefers uncensored versions the Background Text model's, else a free
// idle Radiance chat model, else the Background Text model, else the conversation's. The ctx returned
// says why it was chosen.
func (w Writers) Chore(ctx context.Context, a accounts.Account, conversationModel string) (context.Context, string) {
	ctx = WithAccount(ctx, a)
	if !modelnames.IsCloud(conversationModel) {
		return Kept(ctx), conversationModel
	}
	if own := w.own(radiance.WithBackground(ctx), a); own.ID != "" {
		return asking.Because(ctx, own.ID, own.Why), own.Named()
	}
	if w.Radiance != nil {
		if models, err := w.Radiance.Catalogue(ctx, w.Models, a); err == nil {
			if resident, ok := radiance.ResidentChat(models, ""); ok {
				if fleet, ferr := w.Radiance.FleetLoad(ctx); ferr == nil {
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
	if w.Assistant != nil {
		model, away := w.Assistant.For(radiance.WithBackground(ctx))
		if model != "" && (!modelnames.IsCloud(model) || !w.Assistant.CloudOut(ctx)) {
			if _, err := w.Model(ctx, a, model); err == nil {
				why := statistics.ReasonDefault
				if away {
					why = statistics.ReasonAway
				}
				return asking.Because(ctx, model, why), w.Assistant.Named(radiance.WithBackground(ctx), model)
			}
		}
	}
	return ctx, conversationModel
}
