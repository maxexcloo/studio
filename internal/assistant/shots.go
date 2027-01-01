package assistant

import (
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// Shots writes a storyboard's shots for domains.Writer, as the account's text model.
func (s *Service) Shots(ctx context.Context, a accounts.Account, brief domains.ShotBrief) (domains.ShotList, error) {
	list, err := s.writeShots(ctx, a, brief)
	return list, Answer(err)
}

func (s *Service) writeShots(ctx context.Context, a accounts.Account, brief domains.ShotBrief) (domains.ShotList, error) {
	if !a.Access.Features["promptAssistant"] {
		return domains.ShotList{}, accounts.FeatureError("promptAssistant")
	}
	model, err := s.Texts().TextModel(ctx, a, "")
	if err != nil {
		return domains.ShotList{}, err
	}
	board := motion.Storyboard{Story: brief.Brief, Count: brief.Count, Characters: Described(brief.Characters)}
	ctx = asking.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	if board.Steering, board.Unwanted, err = s.Writing(ctx, a.ID, "writing", board.Story, board.Characters); err != nil {
		return domains.ShotList{}, err
	}
	telling, err := s.IdeasBrief(ctx, a, "writing", "video", board.Story, board.Characters)
	if err != nil {
		return domains.ShotList{}, err
	}
	plan, err := s.IdeasBy(ctx, a, model).Choose(ctx, board.Ideas(telling), 1)
	if err != nil {
		return domains.ShotList{}, err
	}
	if board.Still, board.Clip, plan.Lost, err = s.shotModels(ctx, a, brief, plan.Lost); err != nil {
		return domains.ShotList{}, err
	}
	ctx = asking.WithJob(ctx, "storyboard")
	ctx = asking.WithPrompts(ctx, brief.Count)
	list, err := board.Write(ctx, a, plan.Ideas[0], s.Texts().Asking(ctx, a, model))
	return domains.ShotList{Title: list.Title, Shots: list.Shots, Idea: plan.Step(0), Writer: list.By}, err
}

// shotModels are what a storyboard's writer is told of the models that make its stills and its clips. A
// model that takes a format of its own gets each clip put into it as it is filmed (Clip). It adds any guide that
// couldn't be looked up to what was lost.
func (s *Service) shotModels(ctx context.Context, a accounts.Account, brief domains.ShotBrief, lost []string) (still, clip string, _ []string, err error) {
	models := s.known(ctx, a)
	named := func(kind, choice string) string {
		if choice != "" && !settings.IsSpeed(choice) {
			return choice
		}
		r, err := tools.ResolveModel(ctx, s.Services, a, generation.Role(kind), choice)
		if err != nil {
			slog.Warn("Studio could not tell which model a storyboard's shots are for", "kind", kind, "error", err)
		}
		return r.Model
	}
	image, video := named("image", brief.ImageModel), named("video", brief.VideoModel)
	if still, err = s.aboutModel(ctx, a, models, image, target.GuideRun{Kind: "image"}); err != nil {
		return "", "", nil, err
	}
	clip, err = s.aboutModel(ctx, a, models, video, target.GuideRun{Kind: "video", Opens: true})
	if err != nil {
		return "", "", nil, err
	}
	for _, made := range []struct{ kind, model string }{{"image", image}, {"video", video}} {
		if why, err := s.unguided(ctx, a, models, made.kind, made.model); err != nil {
			return "", "", nil, err
		} else if why != "" {
			lost = append(lost, why)
		}
	}
	return still, clip, lost, nil
}

// Clip puts a storyboard's shot in its video model's own format for domains.Writer, as Animate does a
// prose prompt: one already in it, or for a model that takes prose, stays as it is.
func (s *Service) Clip(ctx context.Context, a accounts.Account, clip domains.ClipBrief) (prompt, writer string, err error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return "", "", err
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, clip.Model))
	if err != nil {
		return "", "", err
	}
	if !motion.Structured(prompting) || motion.Adapted(clip.Prompt, prompting) || !a.Access.Features["promptAssistant"] {
		return clip.Prompt, "", nil
	}
	video, err := s.Generation(ctx, models, clip.Model)
	if err != nil {
		return "", "", Answer(err)
	}
	still, err := s.Store.Items.Media(ctx, a.ID, clip.Still)
	if err != nil {
		return "", "", err
	}
	brief := animateBrief{Brief: motion.Brief{Model: clip.Model, Prompting: prompting, Audio: video.Audio, Seconds: float64(clip.Seconds),
		Explicit: a.Access.Features["uncensoredModels"], Opening: &still, Theme: motion.Directed(clip.Prompt), Directed: true,
		Decided: motion.Parts{Events: true}, OneTake: true}}
	if brief.writerModel, err = s.Texts().TextModel(ctx, a, ""); err != nil {
		return "", "", Answer(err)
	}
	if brief.Guides, err = s.Guides(ctx, a, models, clip.Model); err != nil {
		return "", "", err
	}
	if err := s.steerMotion(ctx, a, &brief.Brief, clip.Prompt); err != nil {
		return "", "", err
	}
	ctx, brief = s.openOn(ctx, a, brief, still)
	written, err := s.writeMotion(ctx, a, brief)
	return written.Prompt, written.By, Answer(err)
}
