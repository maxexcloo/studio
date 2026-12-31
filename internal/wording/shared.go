package wording

import (
	"regexp"
	"slices"
	"strings"
)

// run is how many words in a row are a phrase, and opened how many of a text's first words are its opening.
const (
	run    = 3
	opened = 8
)

// alikeOpening is the part of an opening two texts share, in order, past which they open in one shape, whatever
// word differs.
const alikeOpening = 0.6

// Stock is what text shares with at least least of others: its runs of three or more words, each as long as it
// goes on, and its opening where as many open in its shape. It leaves out what asked says.
func Stock(text string, others []string, asked string, least int) (phrases []string, opening string) {
	if least < 1 || len(others) < least {
		return nil, ""
	}
	words, theirs := Words(text), make([][]string, len(others))
	grams := make([]map[string]bool, len(others))
	for i, other := range others {
		theirs[i] = Words(other)
		grams[i] = runs(theirs[i])
	}
	said := map[string]bool{}
	for _, word := range Words(asked) {
		said[word] = true
	}
	telling := func(words []string) (n int) {
		for _, word := range words {
			if !MinorWords[word] && len(word) > 2 && !said[word] {
				n++
			}
		}
		return n
	}
	from, to := 0, 0
	end := func() {
		if to > from {
			phrases = append(phrases, strings.Join(words[from:to], " "))
		}
		from, to = 0, 0
	}
	for i := 0; i+run <= len(words); i++ {
		gram, has := strings.Join(words[i:i+run], " "), 0
		for _, g := range grams {
			if g[gram] {
				has++
			}
		}
		if has < least || telling(words[i:i+run]) < run-1 {
			continue
		}
		if to > from && i > to {
			end()
		}
		if to == from {
			from = i
		}
		to = i + run
	}
	end()
	first := words[:min(opened, len(words))]
	alike := 0
	for _, other := range theirs {
		common := inOrder(first, other[:min(opened, len(other))])
		if len(first) == opened && float64(len(common)) >= alikeOpening*opened && telling(common) > 0 {
			alike++
		}
	}
	if alike >= least {
		opening = strings.Join(first, " ")
	}
	return phrases, opening
}

// runs are a text's runs of run words.
func runs(words []string) map[string]bool {
	out := map[string]bool{}
	for i := 0; i+run <= len(words); i++ {
		out[strings.Join(words[i:i+run], " ")] = true
	}
	return out
}

// inOrder are the words two openings share in the same order, the most there are.
func inOrder(a, b []string) []string {
	best := make([][][]string, len(a)+1)
	for i := range best {
		best[i] = make([][]string, len(b)+1)
	}
	for i := range a {
		for j := range b {
			switch {
			case a[i] == b[j]:
				best[i+1][j+1] = append(slices.Clone(best[i][j]), a[i])
			case len(best[i][j+1]) >= len(best[i+1][j]):
				best[i+1][j+1] = best[i][j+1]
			default:
				best[i+1][j+1] = best[i+1][j]
			}
		}
	}
	return best[len(a)][len(b)]
}

var sentence = regexp.MustCompile(`[^.!?\n]+[.!?]*`)

// Common are the sentences every one of texts has.
func Common(texts []string) string {
	if len(texts) == 0 {
		return ""
	}
	return strings.Join(slices.DeleteFunc(sentence.FindAllString(texts[0], -1), func(one string) bool {
		return slices.ContainsFunc(texts, func(text string) bool { return !strings.Contains(text, strings.TrimSpace(one)) })
	}), " ")
}
