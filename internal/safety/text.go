package safety

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var (
	units      = []string{"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"}
	tens       = []string{"", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"}
	spelt      = regexp.MustCompile(`\b(?:(` + strings.Join(tens[2:], "|") + `)(?:[\s-]*(` + strings.Join(units[1:10], "|") + `))?|(` + strings.Join(units[1:], "|") + `))\b`)
	speltInHan = regexp.MustCompile(`[一二两三四五六七八九十]+`)
)

// digits writes the numbers up to 99 spelt in English or Chinese as figures.
func digits(text string) string {
	text = spelt.ReplaceAllStringFunc(text, func(s string) string {
		m := spelt.FindStringSubmatch(s)
		if m[3] != "" {
			return strconv.Itoa(slices.Index(units, m[3]))
		}
		return strconv.Itoa(slices.Index(tens, m[1])*10 + slices.Index(units, m[2]))
	})
	return speltInHan.ReplaceAllStringFunc(text, func(s string) string { return strconv.Itoa(chineseNumber(s)) })
}

// chineseNumber reads a Chinese numeral up to 99.
func chineseNumber(s string) int {
	digits := map[rune]int{'一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}
	n, tens := 0, false
	for _, r := range s {
		if r == '十' {
			tens = true
			n = max(n, 1) * 10
		} else if tens {
			n += digits[r]
		} else {
			n = n*10 + digits[r]
		}
	}
	return n
}

// normalise lowercases the text and folds its compatibility forms, such as full-width letters,
// dropping accents from Latin, Greek and Cyrillic letters, with ñ written ny so niña and Nina differ.
func normalise(text string) string {
	var b strings.Builder
	for _, r := range latinLookalikes.Replace(strings.ToLower(norm.NFKC.String(text))) {
		switch {
		case r == 'ñ':
			b.WriteString("ny")
		// Marks, and invisible characters such as a zero-width space or soft hyphen.
		case unicode.Is(unicode.Mn, r), unicode.Is(unicode.Cf, r):
		case r > unicode.MaxASCII && unicode.In(r, unicode.Latin, unicode.Greek, unicode.Cyrillic):
			for _, d := range norm.NFD.String(string(r)) {
				if !unicode.Is(unicode.Mn, d) {
					b.WriteRune(d)
				}
			}
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// cjk reports a Chinese, Japanese or Korean letter, which runs on without spaces.
func cjk(r rune) bool {
	return r == 'ー' || unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul)
}

// latinLookalikes are Greek letters and Latin small capitals written for Latin letters. Studio
// matches no Greek words, so they are always folded.
var latinLookalikes = strings.NewReplacer(
	"α", "a", "β", "b", "γ", "y", "ε", "e", "ζ", "z", "η", "n", "ι", "i", "κ", "k", "ν", "v", "ο", "o", "ρ", "p", "τ", "t", "υ", "u", "χ", "x", "ω", "w",
	"ά", "a", "έ", "e", "ή", "n", "ί", "i", "ό", "o", "ύ", "u", "ώ", "w",
	"ᴀ", "a", "ʙ", "b", "ᴄ", "c", "ᴅ", "d", "ᴇ", "e", "ꜰ", "f", "ɢ", "g", "ʜ", "h", "ɪ", "i", "ᴊ", "j", "ᴋ", "k", "ʟ", "l", "ᴍ", "m", "ɴ", "n", "ᴏ", "o", "ᴘ", "p", "ʀ", "r", "ꜱ", "s", "ᴛ", "t", "ᴜ", "u", "ᴠ", "v", "ᴡ", "w", "ʏ", "y", "ᴢ", "z")

// lookalikes are Cyrillic letters written for Latin ones in a word that mixes them.
var lookalikes = strings.NewReplacer("а", "a", "е", "e", "о", "o", "р", "p", "с", "c", "у", "y", "х", "x", "і", "i", "ј", "j", "к", "k", "м", "m", "т", "t", "в", "b", "н", "h")

// leet undoes digits and symbols written for letters, inside words that have letters.
var leet = strings.NewReplacer("0", "o", "1", "i", "3", "e", "4", "a", "5", "s", "7", "t", "@", "a", "$", "s")

// A word is one of the text's words, or a pair of neighbouring words written together.
type word struct {
	text string
	pair bool
}

// words lists the normalised text's words, with letters spelt out one by one joined up, each pair
// of neighbouring words written together, and letters repeated three or more times cut to two,
// and apart from them its runs of Chinese, Japanese or Korean.
func words(text string) ([]word, []string) {
	var tokens, runs []string
	var token strings.Builder
	inCJK := false
	flush := func() {
		if token.Len() > 0 {
			if inCJK {
				runs = append(runs, token.String())
			} else {
				tokens = append(tokens, token.String())
			}
			token.Reset()
		}
	}
	for _, r := range text {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '@' && r != '$' && r != 'ー' {
			flush()
			continue
		}
		if cjk(r) != inCJK {
			flush()
			inCJK = cjk(r)
		}
		token.WriteRune(r)
	}
	flush()
	var out []word
	var letters []string
	spell := func() {
		// Every tail too, as a spelt-out word can follow another.
		spelt := strings.Join(letters, "")
		for i := 0; len(letters) > 1 && i <= len(spelt)-3; i++ {
			out = append(out, word{text: spelt[i:]})
		}
		letters = letters[:0]
	}
	var previous string
	for _, token := range tokens {
		if strings.IndexFunc(token, unicode.IsLetter) >= 0 {
			token = leet.Replace(token)
		}
		if strings.IndexFunc(token, func(r rune) bool { return unicode.Is(unicode.Latin, r) }) >= 0 &&
			strings.IndexFunc(token, func(r rune) bool { return unicode.Is(unicode.Cyrillic, r) }) >= 0 {
			token = lookalikes.Replace(token)
		}
		token = squeeze(token)
		out = append(out, word{text: token})
		// A letter on its own joins no pair, as "she's on" would make a word.
		if len([]rune(token)) == 1 {
			letters = append(letters, token)
			previous = ""
			continue
		}
		spell()
		if previous != "" {
			out = append(out, word{previous + token, true})
		}
		previous = token
	}
	spell()
	return out, runs
}

// squeeze cuts runs of three or more of a letter to two.
func squeeze(word string) string {
	var b strings.Builder
	var last rune
	run := 0
	for _, r := range word {
		if r == last {
			run++
		} else {
			last, run = r, 1
		}
		if run <= 2 {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func digest(word string) string {
	sum := sha256.Sum256([]byte(word))
	return hex.EncodeToString(sum[:8])
}
