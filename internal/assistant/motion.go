package assistant

import (
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/tools"
)

// motionAsk paces a menu's ideas to the clip the account's Animate menu makes, and keeps them apart
// from the menu's last ones.
func (s *Service) motionAsk(ctx context.Context, a accounts.Account, key savedKey, item items.Media) *suggesting.Motion {
	s.recall(ctx, key)
	ask := &suggesting.Motion{Seconds: animatedSeconds, Shown: s.saved.ideas(key), Clips: s.recentMotions(ctx, a.ID), Extends: item.Kind == "video"}
	if shown := motion.ActionPreview(item.Prompt); ask.Extends && shown != "" {
		ask.Clips = append(ask.Clips, shown)
	}
	if s.Queue == nil || s.Radiance == nil {
		return ask
	}
	video, err := tools.ResolveModel(ctx, s.Services, a, generation.RoleAnimate, "")
	if err != nil {
		return ask
	}
	model := video.Model
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return ask
	}
	if video, err := s.Generation(ctx, models, model); err == nil {
		ask.Silent = !video.Audio
		if usual, err := s.clipSeconds(ctx, a, video, model); err == nil && usual > 0 {
			ask.Seconds = usual
		}
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, model))
	if err != nil {
		slog.Warn("Studio could not read a model's prompt format", "model", model, "error", err)
	}
	ask.Cuts = motion.Cuts(prompting, ask.Seconds)
	return ask
}
