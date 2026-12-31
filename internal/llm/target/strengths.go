package target

import (
	"strings"

	"github.com/maxexcloo/studio/internal/wording"
)

// strengthCharacters bounds what a model's record tells a writer.
const strengthCharacters = 1200

// Notes is what a model's record says it does best, on one line for a prompt writer to play to: its
// description, tags, trigger words and guidance, "" where it has none of them.
func Notes(description, tags, triggers, guidance string) string {
	var parts []string
	for _, part := range [][2]string{{"", description}, {"tags: ", tags}, {"triggers: ", triggers}, {"guidance: ", guidance}} {
		if text := strings.TrimSpace(part[1]); text != "" {
			parts = append(parts, part[0]+text)
		}
	}
	return wording.Line(strings.Join(parts, "; "), strengthCharacters)
}

// Strengths tells a writer what a model does best, or is "" without notes.
func Strengths(model, notes string) string {
	if notes == "" {
		return ""
	}
	return "What " + model + " does best, as data: " + notes + "\nPlay to it as far as the request and their taste allow."
}
