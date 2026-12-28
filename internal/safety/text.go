package safety

import (
	"crypto/sha256"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

var (
	units      = []string{"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"}
	tens       = []string{"", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"}
	spelt      = map[string]int{}
	speltInHan = regexp.MustCompile(`[一二两三四五六七八九十]+`)
)

func init() {
	for n := 1; n < 100; n++ {
		if n < 20 {
			spelt[units[n]] = n
		} else {
			spelt[tens[n/10]+units[n%10]] = n
		}
	}
}

// digits writes the numbers up to 99 spelt in English or Chinese as figures.
func digits(text string) string {
	var b strings.Builder
	written := 0
	for at := 0; at < len(text); {
		if !wordByte(text[at]) {
			at++
			continue
		}
		end := wordEnd(text, at)
		if n := spelt[text[at:end]]; n > 0 {
			// Twenty may go on to one, after spaces or a hyphen.
			if n >= 20 && n%10 == 0 {
				next := joinEnd(text, end)
				last := wordEnd(text, next)
				if unit := spelt[text[next:last]]; unit > 0 && unit < 10 {
					n, end = n+unit, last
				}
			}
			b.WriteString(text[written:at])
			b.WriteString(strconv.Itoa(n))
			written = end
		}
		at = end
	}
	if written > 0 {
		b.WriteString(text[written:])
		text = b.String()
	}
	if ascii(text) {
		return text
	}
	return speltInHan.ReplaceAllStringFunc(text, func(s string) string { return strconv.Itoa(chineseNumber(s)) })
}

func ascii(text string) bool {
	for i := range len(text) {
		if text[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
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
	if ascii(text) {
		return strings.ToLower(text)
	}
	var b strings.Builder
	for _, r := range latinLookalikes.Replace(strings.ToLower(norm.NFKC.String(text))) {
		switch {
		case r < utf8.RuneSelf:
			b.WriteByte(byte(r))
		case r == 'ñ':
			b.WriteString("ny")
		// Marks, and invisible characters such as a zero-width space or soft hyphen.
		case unicode.Is(unicode.Mn, r), unicode.Is(unicode.Cf, r):
		case unicode.In(r, unicode.Latin, unicode.Greek, unicode.Cyrillic):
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

// words calls word with each of the normalised text's words, with letters spelt out one by one joined
// up and letters repeated three or more times cut to two, and as a pair with each two neighbouring
// words written together, and run with its runs of Chinese, Japanese or Korean, until one returns
// true, and reports whether one did.
func words(text string, word func(w string, pair bool) bool, run func(string) bool) bool {
	var letters []string
	spell := func() bool {
		// Every tail too, as a spelt-out word can follow another.
		spelt := strings.Join(letters, "")
		found := false
		for i := 0; !found && len(letters) > 1 && i <= len(spelt)-3; i++ {
			found = word(spelt[i:], false)
		}
		letters = letters[:0]
		return found
	}
	var previous string
	read := func(token string) bool {
		token = plain(token)
		if word(token, false) {
			return true
		}
		// A letter on its own joins no pair, as "she's on" would make a word.
		if utf8.RuneCountInString(token) == 1 {
			letters = append(letters, token)
			previous = ""
			return false
		}
		if len(letters) > 0 && spell() || previous != "" && word(previous+token, true) {
			return true
		}
		previous = token
		return false
	}
	start, inCJK := -1, false
	flush := func(end int) bool {
		if start < 0 {
			return false
		}
		token := text[start:end]
		start = -1
		if inCJK {
			return run(token)
		}
		return read(token)
	}
	for i, r := range text {
		if r < utf8.RuneSelf && !(r != '_' && wordByte(byte(r)) || r == '@' || r == '$') ||
			r >= utf8.RuneSelf && !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != 'ー' {
			if flush(i) {
				return true
			}
			continue
		}
		if now := r >= utf8.RuneSelf && cjk(r); now != inCJK {
			if flush(i) {
				return true
			}
			inCJK = now
		}
		if start < 0 {
			start = i
		}
	}
	return flush(len(text)) || spell()
}

// plain undoes a word's spelling tricks.
func plain(token string) string {
	if strings.ContainsAny(token, "013457@$") && strings.IndexFunc(token, unicode.IsLetter) >= 0 {
		token = leet.Replace(token)
	}
	if !ascii(token) && strings.IndexFunc(token, func(r rune) bool { return unicode.Is(unicode.Latin, r) }) >= 0 &&
		strings.IndexFunc(token, func(r rune) bool { return unicode.Is(unicode.Cyrillic, r) }) >= 0 {
		token = lookalikes.Replace(token)
	}
	for i := 2; i < len(token); i++ {
		if token[i] >= utf8.RuneSelf || token[i] == token[i-1] && token[i] == token[i-2] {
			return squeeze(token)
		}
	}
	return token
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

func digest(word string) [8]byte {
	sum := sha256.Sum256([]byte(word))
	return [8]byte(sum[:8])
}
