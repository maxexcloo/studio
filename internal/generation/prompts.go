package generation

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// countWord is a number an instruction asks for, in digits or words.
const countWord = `(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a dozen|a few|some)`

// promptInstructions match a request to Studio sent as a prompt, such as "make five images of
// this scene: …"; a finished prompt such as "Create two cats on a sofa" matches none.
var promptInstructions = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\b(?:generate|make|create)\s+(?:me\s+)?` + countWord + `\s+(?:[\w-]+\s+){0,3}?(?:images?|pictures?|photos?|versions?|variations?)\b`),
	regexp.MustCompile(`(?i)\b` + countWord + `\s+(?:[\w-]+\s+){0,3}?variations\s*(?:[:;,]|please\b|of\s+(?:this|the same)\s+scene\b|$)`),
	regexp.MustCompile(`(?i)\bvariations\s+(?:please\b|of\s+(?:this|the same)\s+scene\b)`),
}

// jsonList matches a list of prompts sent as one string.
var jsonList = regexp.MustCompile(`^\s*\[\s*"`)

// promptProblem is why an MCP caller's prompts wouldn't run as meant, or "": what a prompt says runs
// as written, whatever form a model's guide gives it, so Studio refuses these and never mends them.
func promptProblem(given []string) string {
	for _, prompt := range given {
		if jsonList.MatchString(prompt) {
			return "a prompt reads as a list in one string; pass prompts as an array of strings"
		}
		if found := prompts.RefersBack(prompt); found != "" {
			return fmt.Sprintf("a prompt refers to another prompt or an earlier turn (%q) and the model sees each prompt alone; spell out what it refers to in full", found)
		}
		for _, pattern := range promptInstructions {
			if found := pattern.FindString(prompt); found != "" {
				return fmt.Sprintf("a prompt holds an instruction (%q) and prompts run as written; pass the number as count and only what the picture shows as the prompt", strings.Join(strings.Fields(found), " "))
			}
		}
	}
	return ""
}
