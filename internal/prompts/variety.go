package prompts

import (
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"unicode"
)

// Sample is up to n of items drawn at random, in their order, so a long list rotates.
func Sample[T any](rng *rand.Rand, items []T, n int) []T {
	if len(items) <= n {
		return items
	}
	picked := map[int]bool{}
	for _, i := range rng.Perm(len(items))[:n] {
		picked[i] = true
	}
	out := make([]T, 0, n)
	for i, item := range items {
		if picked[i] {
			out = append(out, item)
		}
	}
	return out
}

// Unlike is up to n of texts, each after the first the least like those before it, in the order given
// where several are.
func Unlike(texts []string, n int) []string {
	var out []string
	nearest := make([]float64, len(texts))
	for len(out) < min(n, len(texts)) {
		best := -1
		for i := range texts {
			if nearest[i] <= 1 && (best < 0 || nearest[i] < nearest[best]) {
				best = i
			}
		}
		out = append(out, texts[best])
		for i := range texts {
			nearest[i] = max(nearest[i], Likeness(texts[i], texts[best], ""))
		}
		// Taken.
		nearest[best] = 2
	}
	return out
}

// Overlap is how alike two prompts are, as the Jaccard similarity of their content words other
// than base's, so variations of one prompt compare by what they change.
func Overlap(a, b, base string) float64 {
	skip := contentWords(base)
	x, y := contentWords(a), contentWords(b)
	for w := range skip {
		delete(x, w)
		delete(y, w)
	}
	if base == "" && (len(x) < 6 || len(y) < 6) {
		return 0
	}
	if len(x) == 0 && len(y) == 0 {
		return 1
	}
	shared := 0
	for w := range x {
		if y[w] {
			shared++
		}
	}
	return float64(shared) / float64(len(x)+len(y)-shared)
}

// Added is how many content words text has that base doesn't.
func Added(text, base string) int {
	words, known := contentWords(text), contentWords(base)
	n := 0
	for w := range words {
		if !known[w] {
			n++
		}
	}
	return n
}

// passingWords say little of what a picture shows, so an idea and a prompt sharing one says nothing.
var passingWords = map[string]bool{
	"adult": true, "aged": true, "elderly": true, "female": true, "holding": true, "into": true, "large": true, "male": true,
	"man": true, "middle": true, "old": true, "older": true, "over": true, "people": true, "person": true, "same": true,
	"sitting": true, "small": true, "standing": true, "that": true, "through": true, "under": true, "wearing": true, "while": true,
	"who": true, "woman": true, "year": true, "years": true, "young": true, "younger": true,
}

// TakesUp reports whether a prompt written from an idea of what request asks for shows any of it: by
// the words of the idea that the request doesn't have, in any form. It is lenient, as a writer may use other
// words for the same thing, so false means the prompt plainly passed the idea over.
func TakesUp(prompt, idea, request string) bool {
	telling := tellingWords(idea, request)
	// Too few words to tell a synonym from another idea.
	if len(telling) < 3 {
		return true
	}
	// One word in eight is enough, so a prompt in other words throughout still passes on a single one.
	return sharedWords(telling, contentWords(prompt))*8 >= len(telling)
}

// Likeness is how alike two ideas of what request asks for are, from 0 to 1: the share of the shorter
// one's telling words the other has in any form. Words of the request count for neither.
func Likeness(a, b, request string) float64 {
	x, y := tellingWords(a, request), tellingWords(b, request)
	if len(x) > len(y) {
		x, y = y, x
	}
	if len(x) == 0 {
		return 0
	}
	return float64(sharedWords(x, y)) / float64(len(x))
}

// Recurring are the telling words, in order, that at least half of texts share but request doesn't have.
func Recurring(texts []string, request string) []string {
	seen := map[string]int{}
	for _, text := range texts {
		for word := range tellingWords(text, request) {
			seen[word]++
		}
	}
	maps.DeleteFunc(seen, func(_ string, n int) bool { return n < 2 || 2*n < len(texts) })
	return slices.Sorted(maps.Keys(seen))
}

// tellingWords are the content words of an idea that say what it shows and that request doesn't have
// in any form.
func tellingWords(idea, request string) map[string]bool {
	words, asked := contentWords(idea), contentWords(request)
	maps.DeleteFunc(words, func(word string, _ bool) bool { return passingWords[word] || hasForm(asked, word) })
	return words
}

// sharedWords counts the words that others have in any form.
func sharedWords(words, others map[string]bool) int {
	n := 0
	for word := range words {
		if hasForm(others, word) {
			n++
		}
	}
	return n
}

// hasForm reports whether words has word in any form.
func hasForm(words map[string]bool, word string) bool {
	for other := range words {
		if sameStem(word, other) {
			return true
		}
	}
	return false
}

// sameStem reports whether two words look like forms of one, such as "welder" and "welding".
func sameStem(a, b string) bool {
	x, y := []rune(a), []rune(b)
	if len(x) > len(y) {
		x, y = y, x
	}
	if len(x) < 4 {
		return len(y)-len(x) <= 2 && strings.HasPrefix(string(y), string(x))
	}
	return string(x[:4]) == string(y[:4])
}

var commonWords = map[string]bool{
	"a": true, "an": true, "the": true, "and": true, "or": true, "in": true, "on": true, "at": true,
	"to": true, "of": true, "with": true, "for": true, "from": true, "by": true, "as": true, "is": true,
	"are": true, "her": true, "his": true, "their": true, "its": true, "she": true, "he": true, "they": true,
	"photo": true, "photograph": true, "image": true, "shot": true, "light": true, "lighting": true,
}

// contentWords are text's lowercase words of three letters or more, other than common ones.
func contentWords(text string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }) {
		if len(w) > 2 && !commonWords[w] {
			out[w] = true
		}
	}
	return out
}
