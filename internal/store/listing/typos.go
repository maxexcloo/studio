package listing

import (
	"database/sql/driver"
	"strings"
	"unicode"
	"unicode/utf8"

	"modernc.org/sqlite"
)

// `typo(word, term)` is whether an indexed term is within the typos a search word allows.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("typo", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		word, _ := args[0].(string)
		term, _ := args[1].(string)
		return typoDistance([]rune(word), []rune(term)) <= allowedTypos(word), nil
	})
}

// wordRune is a letter or number, which every word the search index is sure to hold has.
func wordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }

// allowedTypos is how many typos a search word may hold, as search engines commonly allow: none
// in a short word, where one would match too many others, one from five letters and two from nine.
func allowedTypos(word string) int {
	if strings.ContainsFunc(word, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		return 0
	}
	switch n := utf8.RuneCountInString(word); {
	case n >= 9:
		return 2
	case n >= 5:
		return 1
	}
	return 0
}

// typoDistance counts the letters added, dropped, changed or swapped with a neighbour between two words.
func typoDistance(a, b []rune) int {
	d := make([][]int, len(a)+1)
	for i := range d {
		d[i] = make([]int, len(b)+1)
		d[i][0] = i
	}
	for j := range d[0] {
		d[0][j] = j
	}
	for i := 1; i <= len(a); i++ {
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			d[i][j] = min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+cost)
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				d[i][j] = min(d[i][j], d[i-2][j-2]+1)
			}
		}
	}
	return d[len(a)][len(b)]
}
