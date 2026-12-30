package writer

import (
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// strengthCharacters bounds what a model's record tells a writer.
const strengthCharacters = 1200

// Strengths is what a model's record says it does best, on one line for a prompt writer to play to: its
// description, tags, trigger words and guidance, "" where it has none of them.
func Strengths(description, tags, triggers, guidance string) string {
	var parts []string
	for _, part := range [][2]string{{"", description}, {"tags: ", tags}, {"triggers: ", triggers}, {"guidance: ", guidance}} {
		if text := strings.TrimSpace(part[1]); text != "" {
			parts = append(parts, part[0]+text)
		}
	}
	return radiance.Line(strings.Join(parts, "; "), strengthCharacters)
}
