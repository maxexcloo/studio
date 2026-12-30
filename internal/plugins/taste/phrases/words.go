package phrases

import (
	"strings"
	"unicode"
)

var ignoredWords = " about after again background before could from have into just made make more only over same some than that their them then there these they this through under very what when where which while will with would "

// WordsIn are the words of a text that can teach something, in lower case.
func WordsIn(text string) map[string]bool {
	out := map[string]bool{}
	for _, word := range strings.FieldsFunc(strings.ToLower(text), func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsNumber(c) }) {
		if len(word) >= 4 && !strings.Contains(ignoredWords, " "+word+" ") && !noise[word] {
			out[word] = true
		}
	}
	return out
}
