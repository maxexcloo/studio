package motion

import (
	"context"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

const shotInstruction = `Write the shot list of one short video from the story or idea in the user message: exactly %d shot(s), in playing order, that together tell it from start to finish.
For each shot write:
- "prompt": what the shot shows as it opens and what then happens in it, one continuous action that leaves something changed, as quiet or as wild as the story is there. Say again in every one whatever carries over from other shots, so the same people and places look the same.
- "camera": the framing and camera movement in a few words, left out of "prompt".
- "seconds": the shot's length in whole seconds, from 2 to 10.
- "characters": the names of the people listed below that it shows, or [].
Also give the whole a "title" of at most six words in Title Case.`

// Storyboard is a video of Count shots told from a story or idea.
type Storyboard struct {
	Story string
	Count int
	// Characters lists the people it may show, with how they look.
	Characters string
	// Still and Clip are what the writer is told of the models that make each shot's picture and clip.
	Still, Clip string
	// Steering is the person's taste, and Unwanted why a shot goes against what they never want, or "".
	Steering string
	Unwanted func(text string) string
}

// ShotList is a storyboard's shots with a title for the whole.
type ShotList struct {
	Title string `json:"title"`
	Shots []Shot `json:"shots"`
	// By is the text model that wrote them.
	By string `json:"-"`
}

// Shot is one shot as the text model wrote it, naming the characters it shows.
type Shot struct {
	Prompt     string   `json:"prompt"`
	Camera     string   `json:"camera"`
	Seconds    float64  `json:"seconds"`
	Characters []string `json:"characters"`
}

func (s Storyboard) people() string {
	if s.Characters == "" {
		return ""
	}
	return "The people it may show. Studio puts their descriptions before each prompt that lists them, so refer to them there by a few words of their look, never by name:\n" + s.Characters
}

// models is what a storyboard's writer is told of the models that make its stills and clips.
func (s Storyboard) models() string {
	if s.Still == "" && s.Clip == "" {
		return ""
	}
	return prompts.Lines("Each prompt first makes its shot's opening picture and then films the clip from it, so write plain prose that suits both models below, without the section labels, tags or timecodes of their guides, which Studio adds.",
		s.Still, s.Clip)
}

// Ideas is a brief for ideas of how to tell the story: base, with what Studio knows of the person.
func (s Storyboard) Ideas(base ideas.Brief) ideas.Brief {
	base.Request, base.Context, base.Whole = s.Story, s.people(), true
	base.Goal = fmt.Sprintf("Each idea is one way to tell the whole story in a video of %d shot(s), from start to finish, with every event, person and place the request gives.", s.Count)
	return base
}

// Write writes the shots, telling the story the way idea does, for a.
func (s Storyboard) Write(ctx context.Context, a accounts.Account, idea string, ask ideas.Ask) (ShotList, error) {
	instruction := prompts.Lines(fmt.Sprintf(shotInstruction, s.Count), "Tell it this way, as data, where it leaves the story as given: "+idea, prompts.Craft, s.models(), s.Steering, s.people(),
		prompts.Data("the story and the people"), prompts.JSON(`{"title": "<title>", "shots": [{"prompt": "<prompt>", "camera": "<camera>", "seconds": 5, "characters": ["<name>"]}]}`))
	list, by, err := asking.Write(ctx, prompts.Written(a, instruction, s.Story), ask, func(list *ShotList) string {
		if len(list.Shots) != s.Count {
			return fmt.Sprintf("Your reply had %d shots, not %d.", len(list.Shots), s.Count)
		}
		list.Title = prompts.MenuText(list.Title, 160)
		for i := range list.Shots {
			t := &list.Shots[i]
			t.Prompt, t.Camera = strings.TrimSpace(t.Prompt), strings.TrimSpace(t.Camera)
			if t.Prompt == "" {
				return fmt.Sprintf("Shot %d had no \"prompt\".", i+1)
			}
			if why := s.Unwanted(t.Prompt + "\n" + t.Camera); why != "" {
				return fmt.Sprintf("Shot %d: %s", i+1, why)
			}
		}
		return ""
	})
	list.By = by
	return list, err
}
