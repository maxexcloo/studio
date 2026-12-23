package prompts

import (
	"math/rand/v2"
	"regexp"
	"strings"
)

// drawn matches one innermost group of alternatives, such as "{rain|fog|first snow}".
var drawn = regexp.MustCompile(`\{([^{}]*\|[^{}]*)\}`)

// Draw picks one alternative from each "{a|b|c}" group in text, innermost first, so a template
// reads differently each time it is used. Braces without a "|" stay as written.
func Draw(rng *rand.Rand, text string) string {
	for drawn.MatchString(text) {
		text = drawn.ReplaceAllStringFunc(text, func(group string) string {
			options := strings.Split(group[1:len(group)-1], "|")
			return strings.TrimSpace(options[rng.IntN(len(options))])
		})
	}
	return text
}
