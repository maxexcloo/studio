package assistant

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Pick for Me writes just what picking the template it chose would have, that template's own words, shape and rules
// with it, and names it.
func TestPickForMeRunsWhatItChose(t *testing.T) {
	t.Parallel()
	const prompt = `{"prompt":"An old sailor mends a net by lamplight","summary":"slow hands"}`
	for name, c := range map[string]struct {
		pick, chosen, id string
		mode             rewriting.Action
	}{
		"a changed outfit":  {"change:pick-outfit", "Streetwear", "change:streetwear", rewriting.ActionEdit},
		"a picture's shape": {"change:pick-social", "Paparazzi", "change:paparazzi", rewriting.ActionRecreate},
		"a quiet clip":      {"animate:pick-social", "Oddly Satisfying", "animate:satisfying", rewriting.ActionAnimate},
		"a camera's move":   {"animate:pick-camera", "Push In", "animate:push-in", rewriting.ActionAnimate},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			write := func(template string, replies ...string) (last []radiance.ChatMessage, summary string, draft Draft, asks int) {
				s, a, item, asked := openStudio(t, replies...)
				if c.mode == rewriting.ActionAnimate {
					res, err := s.Animate(t.Context(), a, AnimateInput{IDs: []int64{item.ID}, Model: "cloud/talker", GenerationModel: radiancefake.VideoModel, Theme: template, Seconds: 5}, false)
					if err != nil || res.Prompts[0].Error != "" {
						t.Fatalf("%s: %+v %v", template, res, err)
					}
					summary = res.Prompts[0].Summary
					steps := res.Prompts[0].Steps
					if want, _, _ := strings.Cut(steps[len(steps)-1].Detail, " · "); want != c.chosen {
						t.Errorf("%s: Prompt History says %q", template, want)
					}
				} else {
					var err error
					if draft, err = s.Assist(t.Context(), a, Input{Action: "ask-change", Model: "cloud/talker", GenerationModel: radiancefake.ImageModel,
						MediaID: item.ID, Prompt: item.Prompt, TemplateID: template, Mode: c.mode}); err != nil {
						t.Fatal(err)
					}
					summary = draft.Summary
				}
				return (*asked)[len(*asked)-1], summary, draft, len(*asked)
			}
			pressed, none, direct, asks := write(c.id, prompt)
			picked, summary, draft, more := write(c.pick, `{"choice":"`+c.chosen+`"}`, prompt)
			if picked[0].Content != pressed[0].Content || picked[1].Content != pressed[1].Content || more != asks+1 {
				t.Errorf("picked in %d calls, not %d, and wrote from:\n%s\nnot from:\n%s", more, asks+1, picked[0].Content+picked[1].Content, pressed[0].Content+pressed[1].Content)
			}
			if none != "" || !strings.HasPrefix(summary, c.chosen) || draft.Size != direct.Size || draft.Aspect != direct.Aspect {
				t.Errorf("named %q, shaped %q %q, not %q %q", summary, draft.Size, draft.Aspect, direct.Size, direct.Aspect)
			}
			if c.mode == rewriting.ActionAnimate {
				told(t, name, picked[0].Content, []string{"Let nothing impossible happen", "not on the camera"}, nil)
			}
		})
	}
}

// With an instruction typed too, Prompt History names both it and what was chosen for it.
func TestPickForMeIsNamedBesideAnInstruction(t *testing.T) {
	t.Parallel()
	s, a, item, _ := openStudio(t, `{"choice":"Push In"}`, `{"prompt":"An old sailor mends a net by lamplight","summary":"slow hands"}`)
	res, err := s.Animate(t.Context(), a, AnimateInput{IDs: []int64{item.ID}, Model: "cloud/talker", GenerationModel: radiancefake.VideoModel,
		Theme: "animate:pick-camera", Instruction: "He looks up", Seconds: 5}, false)
	if err != nil || res.Prompts[0].Error != "" {
		t.Fatalf("%+v %v", res, err)
	}
	steps := res.Prompts[0].Steps
	if got := steps[len(steps)-1].Detail; !strings.HasPrefix(got, "Push In · He looks up") {
		t.Errorf("Prompt History says %q", got)
	}
}
