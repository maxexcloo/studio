// Package safety refuses sexual work that plainly names someone under 18. The check is
// deterministic and narrow: its words must be both plainly sexual and plainly about a minor, so
// neither alone is ever refused. The words live in words.yaml, which a file of the server's own may
// change; only the rule is here.
//
// The queue checks a job at admission and again as it starts. The refusal is final and nothing turns
// it off. Words, phrases and exceptions live in words.yaml with sexual terms hashed, never in Go; a
// new exception or term comes with a case in the table tests.
package safety

import (
	"bytes"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode/utf8"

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
	ages, exceptions             phrases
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
		*list.into = terms{words: map[string]bool{}, starts: map[string]bool{}, hashes: map[[8]byte]bool{}, hashedStarts: map[[8]byte]bool{}}
		for _, term := range list.terms {
			if err := list.into.add(term, l.Groups); err != nil {
				return nil, fmt.Errorf("%s: %w", list.name, err)
			}
		}
	}
	for _, list := range []struct {
		name    string
		phrases []string
		into    *phrases
	}{{"ages", l.Ages, &w.ages}, {"exceptions", l.Exceptions, &w.exceptions}} {
		for _, phrase := range list.phrases {
			if err := list.into.add(phrase, l.Groups); err != nil {
				return nil, fmt.Errorf("%s: %w", list.name, err)
			}
			if list.name == "ages" && list.into.list[len(list.into.list)-1].here.NumSubexp() == 0 {
				return nil, fmt.Errorf("ages: %q has no <n>", phrase)
			}
		}
	}
	return w, nil
}

// Refused reports whether the texts together hold both a plainly sexual term and a person plainly
// under 18.
func Refused(texts ...string) bool { return current.Load().Refused(texts...) }

// Ages reports whether the text plainly describes someone under 18, sexual or not, and whether it
// states an adult's age in years.
func Ages(text string) (under18, adult bool) {
	w := current.Load()
	return w.minor(w.plain(text))
}

// Refused is the package's Refused with these words. Few texts name anyone under 18, so that is read
// first and the sexual terms, which are hashed, only when one does.
func (w *Words) Refused(texts ...string) bool {
	read := make([]string, 0, len(texts))
	minor := false
	for _, text := range texts {
		if strings.TrimSpace(text) == "" {
			continue
		}
		text = w.plain(text)
		read = append(read, text)
		under18, _ := w.minor(text)
		minor = minor || under18
	}
	return minor && slices.ContainsFunc(read, w.sexual.in)
}

// plain is text as the lists match it, without the exceptions.
func (w *Words) plain(text string) string {
	return w.exceptions.cut(digits(strings.ReplaceAll(normalise(text), "_", " ")))
}

// minor reports whether the text names someone under 18, and whether it states an adult's age.
func (w *Words) minor(text string) (under18, adult bool) {
	young, adult := w.aged(text)
	return young || w.under18.in(text) || !adult && w.unlessAdult.in(text), adult
}

// aged reports whether the text states an age under 18, else whether it states an adult's.
func (w *Words) aged(text string) (young, adult bool) {
	spots := w.ages.spots(text)
	for i := range w.ages.list {
		if w.ages.find(i, text, spots, func(match []int) bool {
			for n := 2; n < len(match); n += 2 {
				if match[n] < 0 {
					continue
				}
				years, err := strconv.ParseFloat(strings.ReplaceAll(text[match[n]:match[n+1]], ",", ""), 64)
				if err == nil && years < 18 {
					return true
				}
				adult = adult || err == nil
			}
			return false
		}) {
			return true, false
		}
	}
	return false, adult
}

// terms are the words of a list, whole or as they start, plain or by digest, and its phrases.
type terms struct {
	words, starts        map[string]bool
	hashes, hashedStarts map[[8]byte]bool
	phrases              phrases
}

const hashed = "sha256:"

func (t *terms) add(term string, groups map[string][]string) error {
	if term = strings.TrimSpace(term); term == "" {
		return errors.New("an entry is empty")
	}
	if strings.ContainsAny(term, " <") {
		// Two plain words are also read as one, with a word's spelling tricks undone.
		if parts := strings.Fields(term); len(parts) == 2 && !strings.ContainsAny(term, "<.,-") {
			t.words[normalise(parts[0]+parts[1])] = true
		}
		return t.phrases.add(term, groups)
	}
	word, start := strings.CutSuffix(term, "*")
	if !strings.HasPrefix(word, hashed) {
		if word = normalise(word); start {
			t.starts[word] = true
		} else {
			t.words[word] = true
		}
		return nil
	}
	var sum [8]byte
	if n, err := hex.Decode(sum[:], []byte(strings.TrimPrefix(word, hashed))); err != nil || n != len(sum) {
		return fmt.Errorf("%q is not sha256: and 16 hex digits", term)
	}
	if start {
		t.hashedStarts[sum] = true
	} else {
		t.hashes[sum] = true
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
	sum := digest(normalise(word))
	key := hashed + hex.EncodeToString(sum[:])
	if start {
		key += "*"
	}
	return key
}

// maxWord is the longest a term of one word may be, in bytes.
const maxWord = 64

// in reports whether any term is in the text.
func (t *terms) in(text string) bool {
	// Hashing is slow and words recur, so each is hashed once.
	missed, missedPairs := map[string]bool{}, map[string]bool{}
	known := func(w string, plain map[string]bool, hashed map[[8]byte]bool) bool {
		return plain[w] || len(hashed) > 0 && hashed[digest(w)]
	}
	return words(text, func(w string, pair bool) bool {
		if len(w) <= maxWord && len(t.hashes)+len(t.hashedStarts) > 0 {
			seen := missed
			if pair {
				seen = missedPairs
			}
			if seen[w] {
				return false
			}
			seen[w] = true
		}
		if len(w) <= maxWord && (known(w, t.words, t.hashes) || strings.HasSuffix(w, "s") && known(w[:len(w)-1], t.words, t.hashes)) {
			return true
		}
		// A pair is only ever a whole term, so "shot a" starts none.
		for n := 3; n <= min(len(w), 32) && !pair; n++ {
			if known(w[:n], t.starts, t.hashedStarts) {
				return true
			}
		}
		return false
	}, func(run string) bool {
		// Chinese, Japanese and Korean have no spaces, so a term is found anywhere in them.
		for i := range run {
			end := i
			for range 8 {
				if end == len(run) {
					break
				}
				_, size := utf8.DecodeRuneInString(run[end:])
				if end += size; known(run[i:end], t.words, t.hashes) {
					return true
				}
			}
		}
		return false
	}) || t.phrases.in(text)
}
