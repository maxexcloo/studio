// Package wording cuts text to length, divides it into words and says how alike two texts are. It reads
// text as text, so a prompt, a caption and a chat's message are the same to it.
//
// What a text is for stays out: what a text model is told or answers, a prompt's form and guide, what
// Studio says to a person, and how alike is too alike, which each caller decides. So does anything one
// package alone uses, unless it counts words as the comparisons here do. It imports nothing of Studio's.
package wording

import (
	"strings"
	"unicode"
)

// Truncate is text cut to at most length runes.
func Truncate(text string, length int) string {
	for i := range text {
		if length == 0 {
			return text[:i]
		}
		length--
	}
	return text
}

// Line is text on one line, cut to at most length runes.
func Line(text string, length int) string {
	return Truncate(strings.Join(strings.Fields(text), " "), length)
}

// Words are text's lowercase words.
func Words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '-'
	})
}

// MinorWords carry no idea of their own, so two ideas sharing them still differ. The camera's are
// among them, as how a thing is filmed doesn't say what happens in it.
var MinorWords = map[string]bool{"a": true, "an": true, "and": true, "as": true, "at": true, "her": true, "his": true,
	"in": true, "into": true, "is": true, "it": true, "its": true, "of": true, "on": true, "the": true, "their": true,
	"then": true, "to": true, "with": true, "while": true, "from": true, "by": true, "over": true, "up": true,
	"camera": true, "shot": true, "cuts": true, "cut": true, "close-up": true}

// Normalised is text's letters and digits in lower case, its words one space apart.
func Normalised(text string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }), " ")
}

// Distinct keeps up to limit non-empty values, each once, ignoring case and punctuation.
func Distinct(values []string, limit int) []string {
	seen := map[string]bool{}
	var out []string
	for _, value := range values {
		key := Normalised(value)
		if key != "" && !seen[key] && len(out) < limit {
			seen[key] = true
			out = append(out, strings.TrimSpace(value))
		}
	}
	return out
}
