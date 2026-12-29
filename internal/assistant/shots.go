package assistant

import (
	"context"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

const shotInstruction = `Write the shot list of one short video from the story or idea in the user message: exactly %d shot(s), in playing order, that together tell it from start to finish.
For each shot write:
- "prompt": what the shot shows as it opens and what then happens in it, a few seconds of one continuous physical action at real-time speed, already under way, that visibly changes something. Nobody only stands, poses, turns or looks, unless the story asks for it. A generation model reads each prompt alone, so say again in every one the setting, time of day, light, look and what people wear that carry over from other shots.
- "camera": the framing and camera movement in a few words, such as "push in, medium close-up". Leave the camera out of "prompt".
- "seconds": the shot's length in whole seconds, from 2 to 10.
- "characters": the names of the people listed below that it shows, or [].
Also give the whole a "title" of at most six words in Title Case.`

// Shots writes a storyboard's shots for plugin.Writer, as the account's text model.
func (s *Service) Shots(ctx context.Context, a store.Account, brief plugin.ShotBrief) (plugin.ShotList, error) {
	list, err := s.writeShots(ctx, a, brief)
	return list, Answer(err)
}

func (s *Service) writeShots(ctx context.Context, a store.Account, brief plugin.ShotBrief) (plugin.ShotList, error) {
	if !a.Access.Features["promptAssistant"] {
		return plugin.ShotList{}, store.FeatureError("promptAssistant")
	}
	model, err := s.Writer(ctx, a, "")
	if err != nil {
		return plugin.ShotList{}, err
	}
	people := ""
	if len(brief.Characters) > 0 {
		people = "The people it may show. Studio puts their descriptions before each prompt that lists them, so refer to them there by a few words of their look, never by name:\n" + Described(brief.Characters)
	}
	steering, unwanted, err := s.Writing(ctx, a.ID, "writing", brief.Brief, Described(brief.Characters))
	if err != nil {
		return plugin.ShotList{}, err
	}
	instruction := prompts.Lines(fmt.Sprintf(shotInstruction, brief.Count), prompts.Craft, steering, people,
		prompts.Data("the story and the people"), prompts.JSON(`{"title": "<title>", "shots": [{"prompt": "<prompt>", "camera": "<camera>", "seconds": 5, "characters": ["<name>"]}]}`))
	ctx = radiance.WithJob(radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"]), "storyboard")
	ctx = radiance.WithPrompts(ctx, brief.Count)
	return WriteAs(ctx, s, a, model, Written(a, instruction, brief.Brief), func(list *plugin.ShotList) string {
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
}
