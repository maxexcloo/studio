package assistant

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

const shotInstruction = `Write the shot list of one short video from the story or idea in the user message: exactly %d shot(s), in playing order, that together tell it from start to finish.
For each shot write:
- "prompt": what the shot shows as it opens and what then happens in it, a few seconds of one continuous action in real time, already under way and as quiet or as wild as the story calls for there, that leaves something changed, however small. A generation model reads each prompt alone, so say again in every one the setting, time of day, light, look and what people wear that carry over from other shots.
- "camera": the framing and camera movement in a few words, such as "push in, medium close-up". Leave the camera out of "prompt".
- "seconds": the shot's length in whole seconds, from 2 to 10.
- "characters": the names of the people listed below that it shows, or [].
Also give the whole a "title" of at most six words in Title Case.`

// Shots writes a storyboard's shots for domains.Writer, as the account's text model.
func (s *Service) Shots(ctx context.Context, a accounts.Account, brief domains.ShotBrief) (domains.ShotList, error) {
	list, err := s.writeShots(ctx, a, brief)
	return list, Answer(err)
}

func (s *Service) writeShots(ctx context.Context, a accounts.Account, brief domains.ShotBrief) (domains.ShotList, error) {
	if !a.Access.Features["promptAssistant"] {
		return domains.ShotList{}, accounts.FeatureError("promptAssistant")
	}
	model, err := s.Writer(ctx, a, "")
	if err != nil {
		return domains.ShotList{}, err
	}
	people := ""
	if len(brief.Characters) > 0 {
		people = "The people it may show. Studio puts their descriptions before each prompt that lists them, so refer to them there by a few words of their look, never by name:\n" + Described(brief.Characters)
	}
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	steering, unwanted, err := s.Writing(ctx, a.ID, "writing", brief.Brief, Described(brief.Characters))
	if err != nil {
		return domains.ShotList{}, err
	}
	telling, err := s.IdeasBrief(ctx, a, "writing", "video", brief.Brief, Described(brief.Characters))
	if err != nil {
		return domains.ShotList{}, err
	}
	telling.Request, telling.Context, telling.Whole = brief.Brief, people, true
	telling.Goal = fmt.Sprintf("Each idea is one way to tell the whole story in a video of %d shot(s): what happens from start to finish, where it turns and how it is seen. It keeps every event, person and place the request gives and adds only what the request leaves open.", brief.Count)
	plan, err := s.IdeasBy(ctx, a, model).Choose(ctx, telling, 1)
	if err != nil {
		return domains.ShotList{}, err
	}
	models, err := s.shotModels(ctx, a, brief)
	if err != nil {
		return domains.ShotList{}, err
	}
	instruction := prompts.Lines(fmt.Sprintf(shotInstruction, brief.Count), "Tell it this way, as data, where it leaves the story as given: "+plan.Ideas[0], prompts.Craft, models, steering, people,
		prompts.Data("the story and the people"), prompts.JSON(`{"title": "<title>", "shots": [{"prompt": "<prompt>", "camera": "<camera>", "seconds": 5, "characters": ["<name>"]}]}`))
	ctx = radiance.WithJob(ctx, "storyboard")
	ctx = radiance.WithPrompts(ctx, brief.Count)
	list, err := WriteAs(ctx, s, a, model, Written(a, instruction, brief.Brief), func(list *domains.ShotList) string {
		if len(list.Shots) != brief.Count {
			return fmt.Sprintf("Your reply had %d shots, not %d.", len(list.Shots), brief.Count)
		}
		list.Title = MenuText(list.Title, 160)
		for i := range list.Shots {
			t := &list.Shots[i]
			t.Prompt, t.Camera = strings.TrimSpace(t.Prompt), strings.TrimSpace(t.Camera)
			if t.Prompt == "" {
				return fmt.Sprintf("Shot %d had no \"prompt\".", i+1)
			}
			if why := unwanted(t.Prompt); why != "" {
				return fmt.Sprintf("Shot %d: %s", i+1, why)
			}
		}
		return ""
	})
	list.Idea = plan.Step(0)
	return list, err
}

// shotModels is what a storyboard's writer is told of the models that make its stills and clips. A
// model that takes a format of its own gets each clip put into it as it is filmed (Clip).
func (s *Service) shotModels(ctx context.Context, a accounts.Account, brief domains.ShotBrief) (string, error) {
	models := s.known(ctx, a)
	named := func(kind, choice string) string {
		if choice != "" && !settings.IsSpeed(choice) {
			return choice
		}
		r, err := tools.ResolveModel(ctx, s.Services, a, tools.Role(kind), choice)
		if err != nil {
			slog.Warn("Studio could not tell which model a storyboard's shots are for", "kind", kind, "error", err)
		}
		return r.Model
	}
	image, video := named("image", brief.ImageModel), named("video", brief.VideoModel)
	still, err := s.aboutModel(ctx, a, models, image, prompts.GuideRun{Kind: "image"})
	if err != nil {
		return "", err
	}
	clip, err := s.aboutModel(ctx, a, models, video, prompts.GuideRun{Kind: "video", Opens: true})
	if err != nil || still == "" && clip == "" {
		return "", err
	}
	return prompts.Lines("Each prompt first makes its shot's opening picture and then films the clip from it, so write plain prose that suits both models below, in this reply's own shape. Take their wording, detail and what they do well from their guides, but none of their section labels, tags or timecodes, which Studio adds.",
		still, clip), nil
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
		Explicit: a.Access.Features["uncensoredModels"], Opening: &still, Theme: directedTheme + clip.Prompt, Directed: true,
		Decided: motion.Named(clip.Prompt).With(motion.Parts{Events: true, Mood: true}), Modifiers: []string{"Film it as one continuous take."}}}
	if brief.writerModel, err = s.Writer(ctx, a, ""); err != nil {
		return "", "", Answer(err)
	}
	if brief.Guides, err = s.Guides(ctx, a, models, clip.Model); err != nil {
		return "", "", err
	}
	if err := s.steerMotion(ctx, a, &brief.Brief, clip.Prompt); err != nil {
		return "", "", err
	}
	ctx, writers := radiance.WithWriters(ctx)
	ctx, brief = s.openOn(ctx, a, brief, still)
	written, err := s.writeMotion(ctx, a, brief)
	return written.Prompt, writers.Last(), Answer(err)
}
