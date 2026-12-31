// Package target is what a writer is told of the model it writes for: its prompting guide, what its record says
// it does best, and the LoRAs loaded or on offer. It is handed the Library's records and reads none itself.
package target

import (
	"regexp"
	"slices"
	"strings"
)

// GuideRun is the kind of run a guide's sections are picked for.
type GuideRun struct {
	// Kind is "image", "edit" or "video".
	Kind string
	// Opens is a video that starts from a picture, and Ends one that also ends on one.
	Opens, Ends bool
}

var (
	// guideHeading is a line that names the section under it: "Video rules:" or "Videos. A clear…".
	guideHeading = regexp.MustCompile(`^(?:([A-Z][^.:]{0,60}):$|(Images?|Edits?|Videos?|Text, pinned frames and references)\. )`)
	guideImage   = regexp.MustCompile(`(?i)\b(?:images?|pictures?)\b`)
	guideVideo   = regexp.MustCompile(`(?i)\b(?:videos?|clips?)\b`)
	guideEdit    = regexp.MustCompile(`(?i)\bedit(?:s|ing)?\b`)
	guideRefs    = regexp.MustCompile(`(?i)\breferences?\b`)
	guideFrames  = regexp.MustCompile(`(?i)\b(?:pinned|start|first|opening) (?:frames?|image)\b`)
	guideExample = regexp.MustCompile(`(?i)^examples?\b`)
	// What a bullet is for, from how it starts.
	bulletEdit  = regexp.MustCompile(`(?i)^- (?:for )?edit(?:s|ing)?\b`)
	bulletText  = regexp.MustCompile(`(?i)^- (?:for )?text-to-(?:image|video)\b`)
	bulletOpens = regexp.MustCompile(`(?i)^- (?:from|with) an? (?:start|starting|first|opening) (?:frame|image|picture)\b`)
	bulletEnds  = regexp.MustCompile(`(?i)\b(?:both pinned frames|start and end frames)\b`)
	// referenceTag is H3's label for a reference picture's subject, a clip or a sound.
	referenceTag = regexp.MustCompile(`<(?:Subject|Video|Audio)\b`)
)

type guideSection struct {
	heading string
	// topic is the kind its text covers, from its own heading or the one that opened its part.
	topic string
	lines []string
}

func guideTopic(heading string) string {
	image, video := guideImage.MatchString(heading), guideVideo.MatchString(heading)
	switch {
	case guideEdit.MatchString(heading):
		return "edit"
	case image && !video:
		return "image"
	case video && !image:
		return "video"
	}
	return ""
}

// guideSections splits a guide at its headings; a paragraph without one belongs to the section
// before it, and an example or a plain heading to the part it stands in.
func guideSections(guide string) []guideSection {
	sections := []guideSection{{}}
	part := ""
	for line := range strings.Lines(guide) {
		line = strings.TrimRight(line, "\r\n")
		if m := guideHeading.FindStringSubmatch(line); m != nil {
			heading := m[1] + m[2]
			topic := guideTopic(heading)
			if m[2] != "" {
				part = topic
			}
			if topic == "" {
				topic = part
			}
			sections = append(sections, guideSection{heading: heading, topic: topic})
		}
		at := &sections[len(sections)-1]
		at.lines = append(at.lines, line)
	}
	return sections
}

// GuideFor is a guide with only the sections and rules that apply to a run, or the whole guide where
// its sections can't be told apart.
func GuideFor(guide string, run GuideRun) string {
	sections := guideSections(guide)
	if len(sections) == 1 {
		return guide
	}
	covers := func(topic string) bool {
		return topic == "" || topic == run.Kind || topic == "image" && run.Kind == "edit"
	}
	pinned := run.Opens && slices.ContainsFunc(sections, func(s guideSection) bool {
		return guideExample.MatchString(s.heading) && guideFrames.MatchString(s.heading)
	})
	var kept []string
	rules := 0
	for _, s := range sections {
		example := guideExample.MatchString(s.heading)
		frames, refs := guideFrames.MatchString(s.heading), guideRefs.MatchString(s.heading)
		switch {
		case !covers(s.topic), refs && !frames && !strings.Contains(s.heading, ","):
			continue
		// A clip that opens on a picture learns from that example alone.
		case example && run.Kind == "video" && (frames && !run.Opens || !frames && pinned):
			continue
		}
		lines := slices.DeleteFunc(slices.Clone(s.lines), func(line string) bool {
			return strings.HasPrefix(line, "- ") && !guideRule(line, run, refs)
		})
		// A heading none of whose rules apply goes with them.
		if len(lines) < len(s.lines) && strings.TrimSpace(strings.Join(lines[1:], "")) == "" {
			continue
		}
		kept = append(kept, lines...)
		if !example && s.heading != "" {
			rules++
		}
	}
	if rules == 0 {
		return guide
	}
	return strings.TrimSpace(strings.Join(kept, "\n"))
}

// guideRule reports whether a rule applies to a run; refs is a section that also covers references,
// which the writers here never use.
func guideRule(line string, run GuideRun, refs bool) bool {
	switch {
	case bulletEdit.MatchString(line):
		return run.Kind == "edit"
	case bulletText.MatchString(line):
		return run.Kind != "edit" && !run.Opens
	case bulletOpens.MatchString(line):
		return run.Opens
	case refs && bulletEnds.MatchString(line):
		return run.Ends
	case refs:
		return !guideRefs.MatchString(line) && !referenceTag.MatchString(line)
	}
	return true
}

// Guide is a generation model's prompting guide, or its family's, or "" without one.
func Guide(model string, guides []string) string {
	if len(guides) == 0 {
		return ""
	}
	return "Prompting guide for " + model + ", which decides the prompt's length, format and wording conventions:\n" + strings.Join(guides, "\n")
}

// GuideIn is Guide with only the sections and rules of the guides that apply to run (GuideFor).
func GuideIn(model string, guides []string, run GuideRun) string {
	kept := make([]string, len(guides))
	for i, guide := range guides {
		kept[i] = GuideFor(guide, run)
	}
	return Guide(model, kept)
}
