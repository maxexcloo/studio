package safety

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// phrases are a list's phrases, each tried only where its first word or number is, as trying every
// expression on the whole of a long text is slow.
type phrases struct {
	list []phrase
	// words are the phrases by the word they may start with, and numbers and adults those starting
	// with <n> and <adult> by the word or dash after it.
	words, numbers, adults map[string][]opening
	// anyNumber start with <n> and something else, foreign with <n> and a word \b doesn't know, and
	// anyAdult with <adult> and either.
	anyNumber, foreign, anyAdult []int
	// anywhere are tried on the whole text.
	anywhere []int
}

// An opening is a phrase a word may start, when a word of each of then follows it in turn.
type opening struct {
	phrase int
	then   []map[string]bool
}

// A phrase's expression, and the same one matching only at the start of what it is given.
type phrase struct{ anywhere, here *regexp.Regexp }

// spot is where a phrase may start. A number such as 1,200 has a spot at each of its figures, chain
// being the first: a phrase that doesn't match there matches at none of the others.
type spot struct{ at, chain int }

func (p *phrases) add(source string, groups map[string][]string) error {
	expression, err := pattern(source, groups, 0)
	if err != nil {
		return fmt.Errorf("%q: %w", source, err)
	}
	anywhere, err := regexp.Compile(expression)
	if err != nil {
		return err
	}
	if p.words == nil {
		p.words, p.numbers, p.adults = map[string][]opening{}, map[string][]opening{}, map[string][]opening{}
	}
	p.list = append(p.list, phrase{anywhere, regexp.MustCompile(`^(?:` + expression + `)`)})
	p.index(len(p.list)-1, phraseTokens(source), groups)
	return nil
}

// index notes where phrase i may start. What it can't tell is tried anywhere.
func (p *phrases) index(i int, tokens []string, groups map[string][]string) {
	note := func(list []int) []int {
		if slices.Contains(list, i) {
			return list
		}
		return append(list, i)
	}
	name, rest := leadingGroup(tokens)
	if name == "" {
		word := leadingWord(tokens)
		if word == "" {
			p.anywhere = note(p.anywhere)
			return
		}
		var then []map[string]bool
		if word == tokens[0] {
			then = following(tokens[1:], groups)
		}
		for _, w := range []string{word, word + "s"} {
			p.words[w] = append(p.words[w], opening{i, then})
		}
		return
	}
	switch {
	case name == "n":
		if rest != "" {
			tokens = append([]string{rest}, tokens[1:]...)
		} else {
			tokens = tokens[1:]
		}
		words, whole, foreign, other := next(tokens, groups)
		var then []map[string]bool
		if whole {
			then = following(tokens[1:], groups)
		}
		for w := range words {
			p.numbers[w] = append(p.numbers[w], opening{i, then})
		}
		if foreign {
			p.foreign = note(p.foreign)
		}
		if other {
			p.anyNumber = note(p.anyNumber)
		}
	case name == "adult":
		then := following(tokens[1:], groups)
		if rest != "" || len(then) == 0 {
			p.anyAdult = note(p.anyAdult)
			return
		}
		for w := range then[0] {
			p.adults[w] = append(p.adults[w], opening{i, then[1:]})
		}
	case len(groups[name]) > 0 && rest == "":
		for _, item := range groups[name] {
			p.index(i, append(phraseTokens(item), tokens[1:]...), groups)
		}
	default:
		p.anywhere = note(p.anywhere)
	}
}

const dash = "-"

// next are the words or dash tokens may start with, whether each is a whole token, and whether
// tokens may start with a word \b doesn't know or with something else, such as a number or nothing.
func next(tokens []string, groups map[string][]string) (words map[string]bool, whole, foreign, other bool) {
	words, whole = map[string]bool{}, true
	options := [][]string{tokens[:min(len(tokens), 1)]}
	if name, rest := leadingGroup(tokens); len(groups[name]) > 0 && rest == "" {
		options = options[:0]
		for _, item := range groups[name] {
			options = append(options, phraseTokens(item))
		}
	}
	for _, option := range options {
		word := leadingWord(option)
		whole = whole && len(option) == 1 && option[0] == word
		switch {
		case word != "" && !figure(word[0]):
			words[word], words[word+"s"] = true, true
		case len(option) > 0 && option[0] == dash:
			words[dash] = true
		case len(option) > 0 && option[0][0] >= utf8.RuneSelf:
			foreign = true
		default:
			other = true
		}
	}
	return words, whole, foreign, other
}

// following are the words that must follow one another for as many of tokens as that is known of.
func following(tokens []string, groups map[string][]string) (then []map[string]bool) {
	for {
		words, whole, foreign, other := next(tokens, groups)
		if foreign || other || words[dash] {
			return then
		}
		if then = append(then, words); !whole {
			return then
		}
		tokens = tokens[1:]
	}
}

// follows reports whether a word of each of then follows, in turn, the word that ends at at.
func follows(text string, at int, then []map[string]bool) bool {
	for _, words := range then {
		at = joinEnd(text, possessiveEnd(text, at))
		end := wordEnd(text, at)
		if !words[text[at:end]] {
			return false
		}
		at = end
	}
	return true
}

// leadingGroup is the group the first token starts with, and what follows it in that token.
func leadingGroup(tokens []string) (name, rest string) {
	if len(tokens) == 0 {
		return "", ""
	}
	m := groupName.FindStringSubmatchIndex(tokens[0])
	if m == nil || m[0] != 0 {
		return "", ""
	}
	return tokens[0][m[2]:m[3]], tokens[0][m[1]:]
}

// leadingWord is what \b sees as the first token's first word, empty for one that starts with none
// or holds a group.
func leadingWord(tokens []string) string {
	if len(tokens) == 0 || strings.Contains(tokens[0], "<") {
		return ""
	}
	return tokens[0][:wordEnd(tokens[0], 0)]
}

// wordByte reports a letter, figure or underscore as \b knows them.
func wordByte(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b >= 'A' && b <= 'Z' || b == '_'
}

func figure(b byte) bool { return b >= '0' && b <= '9' }

func wordEnd(text string, at int) int {
	for at < len(text) && wordByte(text[at]) {
		at++
	}
	return at
}

// joinEnd skips the spaces and hyphens [\s-]* matches.
func joinEnd(text string, at int) int {
	for at < len(text) && strings.IndexByte(" -\t\n\f\r", text[at]) >= 0 {
		at++
	}
	return at
}

// possessiveEnd skips an 's.
func possessiveEnd(text string, at int) int {
	for _, s := range []string{"'s", "’s"} {
		if strings.HasPrefix(text[at:], s) {
			return at + len(s)
		}
	}
	return at
}

// numberEnd is the end of the longest number <n> reads at a figure.
func numberEnd(text string, at int) int {
	for {
		for at < len(text) && figure(text[at]) {
			at++
		}
		if at+1 >= len(text) || text[at] != '.' && text[at] != ',' || !figure(text[at+1]) {
			return at
		}
		at++
	}
}

// spots are where each phrase may start in text, in order; nil when none may.
func (p *phrases) spots(text string) [][]spot {
	var spots [][]spot
	add := func(i int, s spot) {
		if spots == nil {
			spots = make([][]spot, len(p.list))
		}
		if n := len(spots[i]); n == 0 || spots[i][n-1] != s {
			spots[i] = append(spots[i], s)
		}
	}
	note := func(list []int, s spot) {
		for _, i := range list {
			add(i, s)
		}
	}
	open := func(openings []opening, end int, s spot) {
		for _, o := range openings {
			if follows(text, end, o.then) {
				add(o.phrase, s)
			}
		}
	}
	chain, chainEnd := 0, 0
	var word string
	var after int
	var dashed, foreign bool
	for at := 0; at < len(text); {
		if !wordByte(text[at]) {
			at++
			continue
		}
		end := wordEnd(text, at)
		open(p.words[text[at:end]], end, spot{at, at})
		if figure(text[at]) {
			if at >= chainEnd {
				chain, chainEnd = at, numberEnd(text, at)
				start := joinEnd(text, chainEnd)
				after = wordEnd(text, start)
				word = text[start:after]
				dashed = strings.Contains(text[chainEnd:start], dash) || strings.HasPrefix(text[start:], "–")
				foreign = start < len(text) && text[start] >= utf8.RuneSelf
			}
			open(p.numbers[word], after, spot{at, chain})
			open(p.adults[word], after, spot{at, at})
			if dashed {
				open(p.numbers[dash], 0, spot{at, chain})
			}
			if foreign {
				note(p.foreign, spot{at, chain})
			}
			note(p.anyNumber, spot{at, chain})
			note(p.anyAdult, spot{at, at})
		}
		at = end
	}
	return spots
}

// find calls found with each match of phrase i, as FindAllStringSubmatchIndex lists them, until it
// returns true, and reports whether it did.
func (p *phrases) find(i int, text string, spots [][]spot, found func(match []int) bool) bool {
	if slices.Contains(p.anywhere, i) {
		return slices.ContainsFunc(p.list[i].anywhere.FindAllStringSubmatchIndex(text, -1), found)
	}
	if spots == nil {
		return false
	}
	end := 0
	for _, s := range spots[i] {
		if s.at < end || s.chain < s.at && s.chain >= end {
			continue
		}
		match := p.list[i].here.FindStringSubmatchIndex(text[s.at:])
		if match == nil {
			continue
		}
		for j := range match {
			if match[j] >= 0 {
				match[j] += s.at
			}
		}
		if found(match) {
			return true
		}
		end = match[1]
	}
	return false
}

// in reports whether any phrase is in text.
func (p *phrases) in(text string) bool {
	spots := p.spots(text)
	for i := range p.list {
		if p.find(i, text, spots, func([]int) bool { return true }) {
			return true
		}
	}
	return false
}

// cut takes each phrase out of text in turn, so a measurement goes before an age is read beside it.
func (p *phrases) cut(text string) string {
	spots := p.spots(text)
	for i := range p.list {
		var b strings.Builder
		at := 0
		p.find(i, text, spots, func(match []int) bool {
			b.WriteString(text[at:match[0]])
			b.WriteString(" | ")
			at = match[1]
			return false
		})
		if b.Len() > 0 {
			b.WriteString(text[at:])
			text = b.String()
			spots = p.spots(text)
		}
	}
	return text
}

var groupName = regexp.MustCompile(`<([a-z-]+)>`)

func phraseTokens(phrase string) []string {
	return strings.Fields(strings.ReplaceAll(normalise(phrase), ",", " , "))
}

// pattern is a phrase, written as words.yaml documents, as an expression over normalised text.
func pattern(phrase string, groups map[string][]string, depth int) (string, error) {
	if depth > 5 {
		return "", errors.New("its groups name each other")
	}
	var b strings.Builder
	tokens := phraseTokens(phrase)
	for i, token := range tokens {
		switch token {
		case ",":
			b.WriteString(`[\s,(:-]*`)
			continue
		case "-":
			b.WriteString(`\s*[-–]\s*`)
			continue
		case ".":
			b.WriteString(`\s*(?:[.,;:!?)]+(?:\s|$)|[\n|]|$)`)
			continue
		}
		afterNumber := i > 0 && strings.HasSuffix(tokens[i-1], "<n>")
		if afterNumber {
			b.WriteString(`[\s-]*`)
		} else if i > 0 && !strings.Contains(",-", tokens[i-1]) {
			b.WriteString(`[\s-]+`)
		}
		var word strings.Builder
		at := 0
		for _, m := range groupName.FindAllStringSubmatchIndex(token, -1) {
			word.WriteString(regexp.QuoteMeta(token[at:m[0]]))
			at = m[1]
			switch name := token[m[2]:m[3]]; name {
			case "n":
				word.WriteString(`(\d+(?:[.,]\d+)*)`)
			case "adult":
				word.WriteString(`(?:1[89]|[2-9]\d)`)
			case "any":
				word.WriteString(`\pL+`)
			default:
				list, ok := groups[name]
				if !ok {
					return "", fmt.Errorf("there is no group <%s>", name)
				}
				var options []string
				for _, item := range list {
					option, err := pattern(item, groups, depth+1)
					if err != nil {
						return "", err
					}
					options = append(options, option)
				}
				word.WriteString("(?:" + strings.Join(options, "|") + ")")
			}
		}
		word.WriteString(regexp.QuoteMeta(token[at:]))
		// \b knows only ASCII letters, and "16yo" has none after its number.
		if first := []rune(token)[0]; first < unicode.MaxASCII && !afterNumber {
			b.WriteString(`\b`)
		}
		b.WriteString(word.String())
		if last := token[len(token)-1]; last < unicode.MaxASCII && (i == len(tokens)-1 || !strings.HasSuffix(token, "<n>")) {
			if unicode.IsLetter(rune(last)) {
				b.WriteString(`(?:['’]?s)?`)
			}
			b.WriteString(`\b`)
		}
	}
	return b.String(), nil
}
