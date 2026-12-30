package listing

import (
	"slices"
	"strings"
	"unicode"
)

// smallWords say nothing of what a picture shows, so a search passes over them beside other words.
var smallWords = setOf("a an and are as at be been being but by for from has have her his i in into is it its my of on or our over " +
	"she he some that the their them then there these they this those to under up upon was we were while who with you your")

// adjectives are nouns that take a -y or -ey with little change of sense, as rain does; no rule tells
// those from party and part.
var adjectives = setOf("bloom blur breeze bubble bush cloud crowd curl dirt dust feather flower fog frost fur gloom glow grain grass haze hill " +
	"ice leaf mess mist moon moss mud rain rock rust salt sand shade shadow shine silk smoke snow star steam storm sun velvet water wave wind wood")

// irregular are plurals no ending makes.
var irregular = map[string]string{"children": "child", "feet": "foot", "geese": "goose", "knives": "knife", "leaves": "leaf", "men": "man",
	"mice": "mouse", "people": "person", "scarves": "scarf", "shelves": "shelf", "teeth": "tooth", "wolves": "wolf", "women": "woman"}

// fixed are words whose ending is their own.
var fixed = setOf("bedding during earring evening red wedding wed")

func setOf(words string) map[string]bool {
	set := map[string]bool{}
	for word := range strings.FieldsSeq(words) {
		set[word] = true
	}
	return set
}

// undouble drops a last letter that doubles the one before, as running's second n does.
func undouble(word string) string {
	if n := len(word); n > 2 && word[n-1] == word[n-2] {
		return word[:n-1]
	}
	return word
}

// bases are the words a word may be a form of, itself first: raining and rainy are rain's. Some are no
// words at all, which finds nothing.
func bases(word string) []string {
	out := []string{word}
	add := func(base string) {
		if len(base) > 2 && strings.ContainsAny(base, "aeiouy") && !slices.Contains(out, base) {
			out = append(out, base)
		}
	}
	if base := irregular[word]; base != "" {
		add(base)
	}
	if fixed[word] {
		return out
	}
	stem := func(ending string) (string, bool) {
		rest, ok := strings.CutSuffix(word, ending)
		return rest, ok && len(rest) > 2
	}
	if rest, ok := stem("ies"); ok {
		add(rest + "y")
	} else if rest, ok := stem("es"); ok {
		add(rest + "e")
		if strings.HasSuffix(rest, "s") || strings.HasSuffix(rest, "x") || strings.HasSuffix(rest, "z") || strings.HasSuffix(rest, "ch") || strings.HasSuffix(rest, "sh") {
			add(rest)
		}
	} else if rest, ok := stem("s"); ok && !strings.HasSuffix(rest, "s") && !strings.HasSuffix(rest, "u") && !strings.HasSuffix(rest, "i") {
		add(rest)
	}
	if rest, ok := stem("ied"); ok {
		add(rest + "y")
	} else if rest, ok := stem("ed"); ok && !strings.HasSuffix(rest, "e") {
		add(rest)
		add(undouble(rest))
		add(rest + "e")
	}
	if rest, ok := stem("ing"); ok {
		add(rest)
		add(undouble(rest))
		add(rest + "e")
	}
	if rest, ok := strings.CutSuffix(word, "y"); ok {
		for _, noun := range []string{rest, undouble(rest), rest + "e", strings.TrimSuffix(rest, "e")} {
			if adjectives[noun] {
				add(noun)
			}
		}
	}
	return out
}

// forms are the words that share a base with a word, itself included.
func forms(word string) []string {
	out := []string{word}
	if strings.ContainsFunc(word, func(r rune) bool { return r < 'a' || r > 'z' }) {
		return out
	}
	add := func(forms ...string) {
		for _, form := range forms {
			if !slices.Contains(out, form) && !fixed[form] {
				out = append(out, form)
			}
		}
	}
	for _, base := range bases(word) {
		add(base)
		if fixed[base] || len(base) < 3 {
			continue
		}
		last := base[len(base)-1:]
		stem := strings.TrimSuffix(base, "e")
		add(base+"s", base+"es", stem+"ing", stem+"ed", base+last+"ing", base+last+"ed")
		if rest, ok := strings.CutSuffix(base, "y"); ok {
			add(rest+"ies", rest+"ied")
		}
		if adjectives[base] {
			add(stem+"y", base+"y", base+last+"y")
		}
		for plural, one := range irregular {
			if one == base {
				add(plural)
			}
		}
	}
	return out
}

// tokens are a text's words as the search index splits them, near enough to compare names by.
func tokens(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !wordRune(r) })
}

// searched is one thing a search looks for: a word, or several joined by a sign, such as flux-2.
type searched struct {
	text string
	// parts are its tokens, and forms its other forms where it is one plain word.
	parts, forms []string
}

func newSearched(text string) searched {
	word := searched{text: text, parts: tokens(text)}
	if len(word.parts) == 1 && word.parts[0] == text {
		word.forms = forms(text)
	}
	return word
}

// match is the index's expression for the word: as the start of one, so a search finds as it is
// typed, or as any of its forms.
func (w searched) match() string {
	match := phrase(w.text) + "*"
	for _, form := range w.forms {
		if form != w.text {
			match += " OR " + phrase(form)
		}
	}
	return match
}

// names reports whether a name's tokens hold the word as match would find it.
func (w searched) names(name []string) bool {
	for at := range name {
		if len(w.parts) == 0 || at+len(w.parts) > len(name) {
			return false
		}
		last := at + len(w.parts) - 1
		if slices.Equal(name[at:last], w.parts[:len(w.parts)-1]) && strings.HasPrefix(name[last], w.parts[len(w.parts)-1]) {
			return true
		}
		if slices.Contains(w.forms, name[at]) {
			return true
		}
	}
	return false
}

// phrase quotes text for the index, which reads it as words in that order.
func phrase(text string) string { return `"` + strings.ReplaceAll(text, `"`, `""`) + `"` }

// mostWords and mostSigns keep a whole prompt pasted into search quick, and its count of words within a
// byte; the phrase it makes still holds them all.
const (
	mostWords = 200
	mostSigns = 20
)

// searchTerms are what a typed search looks for: its words without the small ones and those typed
// twice, the signs apart from them, such as an emoji, and the phrase it makes from its first word to
// its last, empty for fewer than two. A search of small words or signs alone looks for those.
func searchTerms(search string) (words []searched, signs []string, whole string) {
	var kept []string
	first, last := -1, -1
	typed := strings.Fields(strings.ToLower(strings.ReplaceAll(search, "\x00", "")))
	for i, word := range typed {
		word = strings.TrimFunc(word, unicode.IsPunct)
		word = strings.TrimSuffix(strings.TrimSuffix(word, "'s"), "’s")
		typed[i] = word
		switch {
		case word == "" || smallWords[word]:
			continue
		case !strings.ContainsFunc(word, wordRune):
			if len(signs) < mostSigns {
				signs = append(signs, word)
			}
			continue
		}
		if first < 0 {
			first = i
		}
		last = i
		if !slices.Contains(kept, word) && len(kept) < mostWords {
			kept = append(kept, word)
		}
	}
	if len(kept) == 0 && len(signs) == 0 {
		for i, word := range typed {
			if word != "" && !slices.Contains(kept, word) && len(kept) < mostWords {
				kept = append(kept, word)
				last = i
			}
		}
		first = 0
	} else if len(kept) == 0 {
		// Signs alone are looked for as words are.
		kept, signs = signs, nil
	}
	for _, word := range kept {
		words = append(words, newSearched(word))
	}
	if len(words) > 1 && first >= 0 {
		whole = strings.Join(typed[first:last+1], " ")
	}
	return words, signs, whole
}

// Ranks reports whether a search lists its best matches first: one of several words does, while a
// single word matches or doesn't.
func Ranks(search string) bool {
	words, _, _ := searchTerms(search)
	return len(words) > 1
}

// enough is how many of a search's words a close match holds: two thirds of them, so more than half
// and never one alone.
func enough(words int) int { return max(2, (2*words+2)/3) }
