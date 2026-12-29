package prompts

import (
	"strings"
	"testing"
)

func TestGuideForPicksTheRunsSections(t *testing.T) {
	t.Parallel()
	guide := `About both.

Rules:
- Keep the subject.
- For edits, lead with the change.
- From a Start frame, write one action.

Images. A still scene.

Image rules:
- One scene.

Example:
An egg.

Videos. An opening, then action.

Video rules:
- Beats in order.

Text, pinned frame and reference rules:
- Write three sections.
- For references, write six sections.
- Define <Subject 1> once.
- When both pinned frames are supplied, link them.

Example:
A moving egg.

Second paragraph.

Example from a pinned frame:
The egg in <Picture 1>.

Example with references:
subject_definitions: an egg.`
	for name, c := range map[string]struct {
		run    GuideRun
		has    []string
		hasNot []string
	}{
		"image":          {GuideRun{Kind: "image"}, []string{"Keep the subject", "One scene", "An egg."}, []string{"For edits", "Start frame", "Beats", "moving egg"}},
		"edit":           {GuideRun{Kind: "edit"}, []string{"For edits", "One scene"}, []string{"Start frame", "Beats"}},
		"text video":     {GuideRun{Kind: "video"}, []string{"Beats", "three sections", "A moving egg.\n\nSecond"}, []string{"One scene", "An egg.", "six sections", "<Subject 1>", "both pinned", "<Picture 1>", "subject_definitions"}},
		"from a picture": {GuideRun{Kind: "video", Opens: true}, []string{"Start frame", "<Picture 1>"}, []string{"moving egg", "Second", "both pinned", "subject_definitions"}},
		"to a picture":   {GuideRun{Kind: "video", Opens: true, Ends: true}, []string{"both pinned"}, nil},
	} {
		got := GuideFor(guide, c.run)
		for _, want := range c.has {
			if !strings.Contains(got, want) {
				t.Errorf("%s lacks %q:\n%s", name, want, got)
			}
		}
		for _, not := range c.hasNot {
			if strings.Contains(got, not) {
				t.Errorf("%s has %q:\n%s", name, not, got)
			}
		}
	}
	for _, whole := range []string{"Write tags.", "Prose only.\n\nImage rules:\n- One scene."} {
		if got := GuideFor(whole, GuideRun{Kind: "video"}); got != whole {
			t.Errorf("a guide without sections for the run should stay whole, got %q", got)
		}
	}
}

// A family that makes pictures and clips gives a writer only the rules of the run.
func TestGuideInKeepsAnotherKindsRulesOut(t *testing.T) {
	t.Parallel()
	guide := "Rules:\n- Be plain.\n- For edits, state the change.\n\nImage rules:\n- Name the lens.\n\nVideo rules:\n- Beats in order."
	for kind, want := range map[string][3]bool{"image": {true, false, false}, "edit": {true, true, false}, "video": {false, false, true}} {
		got := GuideIn("M", []string{guide}, GuideRun{Kind: kind})
		if has := [3]bool{strings.Contains(got, "Name the lens"), strings.Contains(got, "state the change"), strings.Contains(got, "Beats in order")}; has != want {
			t.Errorf("%s reads %v, want %v:\n%s", kind, has, want, got)
		}
	}
	if GuideIn("M", nil, GuideRun{Kind: "image"}) != "" {
		t.Error("a model without a guide got one")
	}
}
