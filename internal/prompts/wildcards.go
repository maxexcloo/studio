package prompts

import (
	"encoding/json"
	"math/rand/v2"
	"regexp"
	"strings"
)

// braces matches an escaped character or an innermost {...} group.
var braces = regexp.MustCompile(`(?s)\\.|\{(?:[^{}\\]|\\.)*\}`)

// Wildcards writes the prompt count times with one option in place of each {a|b|c} group, nested
// ones from the inside out. A group deals out every option before repeating one, so a run's items
// vary. Escaped braces, {text} and JSON objects stay as written.
func Wildcards(prompt string, count int, rng *rand.Rand) []string {
	type slot struct {
		at    int
		group string
	}
	decks := map[slot][]string{}
	out := make([]string, count)
	for i := range out {
		out[i] = prompt
		at := 0
		for before := ""; before != out[i]; {
			before = out[i]
			out[i] = braces.ReplaceAllStringFunc(before, func(group string) string {
				options := strings.Split(group[1:len(group)-1], "|")
				if group[0] == '\\' || len(options) < 2 || json.Valid([]byte(group)) {
					return group
				}
				at++
				key := slot{at, group}
				if len(decks[key]) == 0 {
					rng.Shuffle(len(options), func(i, j int) { options[i], options[j] = options[j], options[i] })
					decks[key] = options
				}
				option := decks[key][0]
				decks[key] = decks[key][1:]
				return option
			})
		}
	}
	return out
}
