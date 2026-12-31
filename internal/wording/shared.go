package wording

import (
	"regexp"
	"strings"
)

// phrase is how many words in a row are wording two texts share, rather than words both happen to use: what
// #5734 measured a batch's sameness by.
const phrase = 3

// Shared are the phrases of text that at least least of others have too, each as long as it goes on, but for
// those of words that carry no idea of their own or that asked has.
func Shared(text string, others []string, asked string, least int) []string {
	if least < 1 || len(others) < least {
		return nil
	}
	words, has := Words(text), map[string]int{}
	for _, other := range others {
		seen, theirs := map[string]bool{}, Words(other)
		for i := 0; i+phrase <= len(theirs); i++ {
			if run := strings.Join(theirs[i:i+phrase], " "); !seen[run] {
				seen[run] = true
				has[run]++
			}
		}
	}
	said := map[string]bool{}
	for _, word := range Words(asked) {
		said[word] = true
	}
	var out []string
	from, to := 0, 0
	end := func() {
		if to > from {
			out = append(out, strings.Join(words[from:to], " "))
		}
	}
	for i := 0; i+phrase <= len(words); i++ {
		telling := 0
		for _, word := range words[i : i+phrase] {
			if !MinorWords[word] && !said[word] {
				telling++
			}
		}
		if telling < phrase-1 || has[strings.Join(words[i:i+phrase], " ")] < least {
			continue
		}
		if i > to {
			end()
			from = i
		}
		to = i + phrase
	}
	end()
	return out
}

// opening is a text's first sentence, with the space after it.
var opening = regexp.MustCompile(`^\s*[^.!?。！？\n]*(?:[.!?]+["”’)]*(?:\s+|$)|[。！？]+\s*|\n+|[.!?])`)

// Opening cuts text after its first sentence. One of a single sentence is all opening.
func Opening(text string) (first, rest string) {
	end := 0
	for {
		at := opening.FindString(text[end:])
		if at == "" {
			return text, ""
		}
		end += len(at)
		// A mark inside a word, as in 1.5, ends nothing.
		if last := at[len(at)-1]; end < len(text) && (last == '.' || last == '!' || last == '?') {
			continue
		}
		return text[:end], text[end:]
	}
}
