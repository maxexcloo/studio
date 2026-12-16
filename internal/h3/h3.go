// Package h3 is MiniMax H3's prompt format, which Studio writes for H3 and strips where a prompt
// is read as a description.
package h3

import (
	"regexp"
	"strings"
)

// FirstFrame is the line MiniMax's guide leads a first-frame (I2VA) prompt with.
const FirstFrame = "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced."

// format is what an H3 prompt adds around its description: section labels, shot markers and cut
// times, speaker IDs and dialogue tags.
var format = regexp.MustCompile(`(?m)^(integrated_multimodal_description|overall_soundscape|non_diegetic_music):|\[Shot \d+\]|\bAt \d\d:\d\d\.\d{3},|\(S\d(?:,S\d)*\)|</?d>|\[[A-Z][a-z]+\]`)

// Descriptive is a prompt without the format Studio and its motion writer add for H3, leaving
// what it describes.
func Descriptive(prompt string) string {
	return format.ReplaceAllString(strings.ReplaceAll(prompt, FirstFrame, ""), " ")
}
