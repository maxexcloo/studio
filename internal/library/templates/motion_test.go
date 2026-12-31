package templates

import (
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Every Animate template asks for something to happen from the first frame, at real speed, to a
// changed ending, in both its wordings. One whose own direction isn't brisk leaves the energy to the picture.
func TestAnimateTemplatesKeepClipsMoving(t *testing.T) {
	t.Parallel()
	brisk := []string{"chain-reaction", "chase", "lights-change", "mishap", "action", "storm", "swing-throw", "twist", "crash-zoom", "whip-pan", "fpv-drone",
		"dolly-zoom", "argument", "dare", "dance-trend", "objects-alive", "stop-motion"}
	for _, s := range systemTemplates {
		if s.Kind != "animate" {
			continue
		}
		if s.Modifier {
			continue
		}
		if !strings.Contains(s.Video, "real-time speed") {
			t.Errorf("%s has no speed in its fallback: %s", s.ID, s.Video)
		}
		// Pick for Me only chooses which of the others runs.
		if s.Pick {
			continue
		}
		for _, want := range []string{"first frame", "real-time speed"} {
			if !strings.Contains(s.Instruction, want) {
				t.Errorf("%s doesn't ask for %q: %s", s.ID, want, s.Instruction)
			}
		}
		if !s.Open && strings.Contains(s.Instruction, "the picture's own energy") == slices.Contains(brisk, strings.TrimPrefix(s.ID, "animate:")) {
			t.Errorf("%s sets the wrong energy: %s", s.ID, s.Instruction)
		}
		if !regexp.MustCompile(`visibly different from the opening|what the action changed|End with something`).MatchString(s.Instruction) {
			t.Errorf("%s has no changed ending: %s", s.ID, s.Instruction)
		}
		// The template's own words mustn't switch on what only a request may ask for.
		b := motion.Brief{Model: "M", Audio: true, Seconds: 8, Theme: s.Instruction, Opening: &items.Media{Kind: "image"}}
		got := b.Instruction()
		for rule, lifted := range map[string][]string{
			"one continuous take.":          nil,
			"Let nothing impossible happen": {"animate:dolly-zoom", "animate:objects-alive", "animate:stop-motion"},
			"not addressed to the camera":   {"animate:street-interview", "animate:to-camera"},
			"not on the camera":             {"animate:dance-trend", "animate:outfit-reveal", "animate:street-interview", "animate:to-camera"},
			"real-time 1x speed":            nil,
		} {
			if strings.Contains(got, rule) == slices.Contains(lifted, s.ID) {
				t.Errorf("%s has the wrong rule %q", s.ID, rule)
			}
		}
	}
}
