// Package safety refuses sexual work that plainly names someone under 18. The check is
// deterministic and narrow: its words must be both plainly sexual and plainly about a minor, so
// neither alone is ever refused. The words live in words.yaml, which a file of the server's own may
// change; only the rule is here.
package safety

import (
	"bytes"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode"

	"go.yaml.in/yaml/v4"
)

// ErrRefused is a request Studio never makes. It is final: no retry, other model or rewording.
var ErrRefused = errors.New("Studio doesn't make sexual content with anyone under 18")

//go:embed words.yaml
var defaults []byte

// lists are the words the check reads, as words.yaml documents them.
type lists struct {
	Sexual      []string            `yaml:"sexual"`
	Under18     []string            `yaml:"under-18"`
	Ages        []string            `yaml:"ages"`
	UnlessAdult []string            `yaml:"unless-adult"`
	Exceptions  []string            `yaml:"exceptions"`
	Groups      map[string][]string `yaml:"groups"`
}

type changes struct {
	Add    lists `yaml:"add"`
	Remove lists `yaml:"remove"`
}

// Words is the check's words, ready to match.
type Words struct {
	sexual, under18, unlessAdult terms
	ages, exceptions             []*regexp.Regexp
}

var current atomic.Pointer[Words]

func init() {
	words, err := Read("")
	if err != nil {
		panic(err)
	}
	current.Store(words)
}

// Use has the check read words from now on.
func Use(words *Words) { current.Store(words) }

// Read is the default words with the changes the file at path makes to them, or as they are
// without a path.
func Read(path string) (*Words, error) {
	var all lists
	if err := decode(defaults, &all); err != nil {
		return nil, fmt.Errorf("words.yaml: %w", err)
	}
	if path != "" {
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		var change changes
		if err := decode(raw, &change); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		all = change.apply(all)
	}
	words, err := all.compile()
	if err != nil && path != "" {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return words, err
}

func decode(raw []byte, into any) error {
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(into); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}

func (c changes) apply(all lists) lists {
	merge := func(list, add, remove []string) []string {
		list = slices.DeleteFunc(slices.Clone(list), func(term string) bool {
			return slices.ContainsFunc(remove, func(r string) bool { return key(r) == key(term) })
		})
		return append(list, add...)
	}
	groups := map[string][]string{}
	for name, list := range all.Groups {
		groups[name] = merge(list, nil, c.Remove.Groups[name])
	}
	for name, list := range c.Add.Groups {
		groups[name] = append(groups[name], list...)
	}
	return lists{
		Sexual:      merge(all.Sexual, c.Add.Sexual, c.Remove.Sexual),
		Under18:     merge(all.Under18, c.Add.Under18, c.Remove.Under18),
		Ages:        merge(all.Ages, c.Add.Ages, c.Remove.Ages),
		UnlessAdult: merge(all.UnlessAdult, c.Add.UnlessAdult, c.Remove.UnlessAdult),
		Exceptions:  merge(all.Exceptions, c.Add.Exceptions, c.Remove.Exceptions),
		Groups:      groups,
	}
}

func (l lists) compile() (*Words, error) {
	for name, list := range map[string][]string{"sexual": l.Sexual, "under-18": l.Under18, "ages": l.Ages} {
		if len(list) == 0 {
			return nil, fmt.Errorf("%s: at least one entry is needed", name)
		}
	}
	w := &Words{}
	for _, list := range []struct {
		name  string
		terms []string
		into  *terms
	}{{"sexual", l.Sexual, &w.sexual}, {"under-18", l.Under18, &w.under18}, {"unless-adult", l.UnlessAdult, &w.unlessAdult}} {
		*list.into = terms{words: map[string]bool{}, starts: map[string]bool{}}
		for _, term := range list.terms {
			if err := list.into.add(term, l.Groups); err != nil {
				return nil, fmt.Errorf("%s: %w", list.name, err)
			}
		}
	}
	for _, list := range []struct {
		name    string
		phrases []string
		into    *[]*regexp.Regexp
	}{{"ages", l.Ages, &w.ages}, {"exceptions", l.Exceptions, &w.exceptions}} {
		for _, phrase := range list.phrases {
			compiled, err := compile(phrase, l.Groups)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", list.name, err)
			}
			if list.name == "ages" && compiled.NumSubexp() == 0 {
				return nil, fmt.Errorf("ages: %q has no <n>", phrase)
			}
			*list.into = append(*list.into, compiled)
		}
	}
	return w, nil
}

// Refused reports whether the texts together hold both a plainly sexual term and a person plainly
// under 18.
func Refused(texts ...string) bool { return current.Load().Refused(texts...) }

// Refused is the package's Refused with these words.
func (w *Words) Refused(texts ...string) bool {
	var sexual, minor bool
	for _, text := range texts {
		if strings.TrimSpace(text) == "" {
			continue
		}
		text = digits(strings.ReplaceAll(normalise(text), "_", " "))
		// In order, so a measurement goes before an age is read beside it.
		for _, exception := range w.exceptions {
			text = exception.ReplaceAllString(text, " | ")
		}
		words, cjk := words(text)
		sexual = sexual || w.sexual.in(text, words, cjk)
		minor = minor || w.minor(text, words, cjk)
	}
	return sexual && minor
}

func (w *Words) minor(text string, words []word, cjk []string) bool {
	adult := false
	for _, age := range w.ages {
		for _, match := range age.FindAllStringSubmatch(text, -1) {
			for _, n := range match[1:] {
				years, err := strconv.ParseFloat(strings.ReplaceAll(n, ",", ""), 64)
				if err == nil && years < 18 {
					return true
				}
				adult = adult || err == nil
			}
		}
	}
	return w.under18.in(text, words, cjk) || !adult && w.unlessAdult.in(text, words, cjk)
}

// terms are the words of a list by digest, whole or as they start, and its phrases.
type terms struct {
	words, starts map[string]bool
	phrases       []*regexp.Regexp
}

const hashed = "sha256:"

func (t *terms) add(term string, groups map[string][]string) error {
	if strings.TrimSpace(term) == "" {
		return errors.New("an entry is empty")
	}
	if strings.ContainsAny(term, " <") {
		// Two plain words are also read as one, with a word's spelling tricks undone.
		if parts := strings.Fields(term); len(parts) == 2 && !strings.ContainsAny(term, "<.,-") {
			t.words[digest(normalise(parts[0]+parts[1]))] = true
		}
		phrase, err := compile(term, groups)
		t.phrases = append(t.phrases, phrase)
		return err
	}
	digest, start := strings.CutSuffix(strings.TrimPrefix(key(term), hashed), "*")
	if len(digest) != 16 {
		return fmt.Errorf("%q is not sha256: and 16 hex digits", term)
	}
	if start {
		t.starts[digest] = true
	} else {
		t.words[digest] = true
	}
	return nil
}

// key is an entry as entries are compared: a word hashed, so its plain and hashed forms are the same.
func key(term string) string {
	term = strings.TrimSpace(term)
	if strings.HasPrefix(term, hashed) || strings.ContainsAny(term, " <") {
		return strings.ToLower(term)
	}
	word, start := strings.CutSuffix(term, "*")
	key := hashed + digest(normalise(word))
	if start {
		key += "*"
	}
	return key
}

func (t *terms) in(text string, words []word, cjk []string) bool {
	return slices.ContainsFunc(words, func(word word) bool {
		w := word.text
		if t.words[digest(w)] || t.words[digest(strings.TrimSuffix(w, "s"))] {
			return true
		}
		// A pair of words is only ever a whole term, so "shot a" starts none.
		for n := 3; n <= min(len(w), 32) && !word.pair; n++ {
			if t.starts[digest(w[:n])] {
				return true
			}
		}
		return false
	}) || slices.ContainsFunc(cjk, func(run string) bool {
		// Chinese, Japanese and Korean have no spaces, so a term is found anywhere in them.
		letters := []rune(run)
		for i := range letters {
			for n := 1; n <= 8 && i+n <= len(letters); n++ {
				if t.words[digest(string(letters[i:i+n]))] {
					return true
				}
			}
		}
		return false
	}) || slices.ContainsFunc(t.phrases, func(phrase *regexp.Regexp) bool { return phrase.MatchString(text) })
}

var groupName = regexp.MustCompile(`<([a-z-]+)>`)

// compile makes a phrase, written as words.yaml documents, an expression over normalised text.
func compile(phrase string, groups map[string][]string) (*regexp.Regexp, error) {
	source, err := pattern(phrase, groups, 0)
	if err != nil {
		return nil, fmt.Errorf("%q: %w", phrase, err)
	}
	return regexp.Compile(source)
}

func pattern(phrase string, groups map[string][]string, depth int) (string, error) {
	if depth > 5 {
		return "", errors.New("its groups name each other")
	}
	var b strings.Builder
	tokens := strings.Fields(strings.ReplaceAll(normalise(phrase), ",", " , "))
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
