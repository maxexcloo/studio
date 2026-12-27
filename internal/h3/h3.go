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

// opening is an H3 prompt up to where its description's own words start.
var opening = regexp.MustCompile(`(?m)^integrated_multimodal_description:(?:\s*\[Shot 1\])?`)

// Lead opens an H3 prompt's description with words as one sentence, once, leaving every section
// where it was. It reports false for a prompt that isn't H3's.
func Lead(prompt, words string) (string, bool) {
	at := opening.FindStringIndex(prompt)
	if at == nil {
		return prompt, false
	}
	sentence := " " + strings.Join(strings.Fields(words), " ")
	if !strings.ContainsAny(sentence[len(sentence)-1:], ".!?") {
		sentence += "."
	}
	if strings.Contains(prompt, sentence) {
		return prompt, true
	}
	return prompt[:at[1]] + sentence + prompt[at[1]:], true
}
