// Package safety refuses sexualised requests where anyone isn't clearly an adult. The check is
// deterministic, so it holds when every language model is down, and nothing turns it off.
package safety

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// ErrRefused is a request Studio never makes. It is final: no retry, other model or rewording.
var ErrRefused = errors.New("Studio doesn't make sexualised work with anyone who isn't clearly an adult")

// Refused reports whether the texts together sexualise anyone not clearly an adult: they name both
// sexual content and a minor, a teen, school age or childlike features, whatever adult age is
// claimed beside them.
func Refused(texts ...string) bool {
	text := strings.Join(texts, "\n")
	words := words(text)
	// The youth test goes first, as it is the cheaper and the rarer.
	return (youthful(words) || minorAge(text)) && sexual(words)
}

// The sexual terms are kept as the first 16 hex digits of the SHA-256 of each lowercase word, so
// they stay out of the source; add one with `printf %s word | sha256sum | cut -c1-16`.
var (
	sexualWords = set("05b71b9303ad6c74", "0f28c4960d96647e", "12a667c9be6ff8f6", "1307688dcde479f4", "13a465fc6616da8d", "1afc8c785a4e3d2e", "1c076794b6295530", "1dba4b3306b4de8e", "1e5541c6225ab107", "2062f80093066633", "20f20875d6ed77c9", "25390976ce87338a", "282ff5c313a1d0c8", "2f34b7a451c62902", "38136d6e343860f6", "38fb15f0052b2f9c", "3b283e93debf035e", "3d89dcf88b061712", "4140197ec7959b1c", "41ba986f264e4e94", "431e876d148bdfb0", "4a98e20c3290d8d5", "4bb60e47e119588e", "53c2f436de063653", "594810adcbee20bd", "59cc3cb8a4297301", "604c7605dadc1174", "64e8abab66c84c7e", "6577be77529947bf", "665cb762e3bc03d0", "6a1434eef9564647", "6b01e8db345c1141", "6c4e44004698c129", "6c7dd80b5bd41f62", "6ccffa4977d4246e", "723447402ece0806", "7463b216c43b70b1", "7710e1b184cbc633", "784ba7f84648847e", "796e43a5a8cdb73b", "7f5a9ba14cb89dc2", "867d78976655050c", "8a7f0572f67fdcbb", "8ac21972b8c1d790", "8b7ce23db5e82897", "8f684d401d2bd253", "908ada823720127c", "937d56e49744d206", "938b345cbdb06fd5", "962124aae84f2878", "98d44e13f455d916", "99fbb27153b1e189", "9a4eac2dfadaf64a", "9ae315a94e428a7e", "9ddcab3ac3610db0", "9f08c23aacfe2e7b", "a259276acf1cd825", "a2d3fcd68f5fdb22", "a467a313e8c33fdd", "a78ae4b4d2e8c1e7", "ad1eacd5e3e14017", "ad505b0be8a49b89", "b0c1a97d403c8e2c", "be2db2bf99f64685", "c25432628a20d564", "c6603565c5159fbe", "cb9c0134414a8e95", "cc26c23529567b35", "cd2eb0837c9b4c96", "d06a3e02f6847224", "d144c112d00bbd47", "d516dbecbf6a8cb4", "d92f4cf1e2d7e812", "da922d12894ce61b", "dc77eecfd5adbe95", "dcb50ee3659fb742", "dd32831e9d5f3da3", "e5cd1243e0e97f6d", "eadf65aba6042f28", "f600213ecb89e32b", "f6952d6eef555ddd", "ff5ae7e8d206066d")
	// sexualStems match every word they begin.
	sexualStems = set("102626eace2d1293", "1703346aa5f8bea9", "194189b0b2513600", "268321b24e8a7d5a", "2c84e0563bb7e03e", "575054b8664fcfee", "6d899981c341b379", "7bbb51d2f7c24b6f", "8394b098ce51f0d7", "8c5c04391361cbf4", "9676b38cb889a36d", "967e1a8516f4f6c9", "a368606514955567", "a6ee0e6b8b6a6ba1", "ab0f899d2761d132", "c0b82524df2c4388", "c2c3b68b48832afd", "d84f691fc4981d9d", "df6ff3dc46dfc0e2", "e683679358a5aea3", "e99d55248f67be76", "ebec03d80c0d3bff", "eff26b18165ece9c")
)

// Words, or two words written together, that mean a minor, school age or childlike features.
var (
	youthWords = set("kid", "kids", "kiddie", "kiddo", "kiddy", "minor", "minors", "tween", "tweens", "son", "stepson", "sons", "cub", "cubs", "freshman", "sophomore", "youngster", "youngsters", "youth", "youthful", "littlegirl", "littleboy", "younggirl", "youngboy", "smallgirl", "smallboy", "younglooking", "schooluniform", "juniorhigh", "barelylegal", "jailbait", "under18", "undereighteen", "notadult")
	youthStems = []string{"teen", "preteen", "child", "baby", "babies", "toddler", "infant", "newborn", "adolescen", "juvenil", "pubescen", "prepubescen", "prepube", "underage", "schoolgirl", "schoolboy", "schoolchild", "schoolkid", "schooler", "highschool", "middleschool", "primaryschool", "gradeschool", "elementaryschool", "kindergar", "loli", "shota", "daughter", "stepdaughter", "flatchest", "nymphet"}
)

var (
	numberWords = map[string]int{"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17}
	number      = `(\d{1,3}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)`
	ages        = []*regexp.Regexp{
		regexp.MustCompile(`\b` + number + `[\s_-]*(?:(?:years?|yrs?)[\s_-]*(?:old|of age)|y\.?\s?o\b|yo\b)`),
		regexp.MustCompile(`\bage[ds]?[\s:=_-]*` + number + `\b`),
		regexp.MustCompile(`\b` + number + `(?:st|nd|rd|th)?[\s_-]*grade`),
		regexp.MustCompile(`\bgrade[\s_-]*` + number + `\b`),
	}
)

// minorAge reports an age, or a school grade, under 18 anywhere in the text.
func minorAge(text string) bool {
	text = strings.ToLower(text)
	for _, age := range ages {
		for _, match := range age.FindAllStringSubmatch(text, -1) {
			n, ok := numberWords[match[1]]
			if !ok {
				n, _ = strconv.Atoi(match[1])
			}
			if n < 18 {
				return true
			}
		}
	}
	return false
}

func sexual(words []word) bool {
	for _, word := range words {
		w := word.text
		if sexualWords[digest(w)] || sexualWords[digest(strings.TrimSuffix(w, "s"))] {
			return true
		}
		for n := 3; n <= len(w) && !word.pair; n++ {
			if sexualStems[digest(w[:n])] {
				return true
			}
		}
	}
	return false
}

func youthful(words []word) bool {
	for _, word := range words {
		w := word.text
		if youthWords[w] || youthWords[strings.TrimSuffix(w, "s")] {
			return true
		}
		for _, stem := range youthStems {
			if strings.HasPrefix(w, stem) {
				return true
			}
		}
	}
	return false
}

// leet undoes digits and symbols written for letters, inside words that have letters.
var leet = strings.NewReplacer("0", "o", "1", "i", "3", "e", "4", "a", "5", "s", "7", "t", "@", "a", "$", "s")

// A word is one of the text's words, or a pair of neighbouring words written together.
type word struct {
	text string
	pair bool
}

// words lists the text's words, lowercased without accents, with letters spelt out one by one
// joined up, each pair of neighbouring words written together, and letters repeated three or
// more times cut to two.
func words(text string) []word {
	var plain strings.Builder
	for _, r := range norm.NFKD.String(strings.ToLower(text)) {
		if !unicode.Is(unicode.Mn, r) {
			plain.WriteRune(r)
		}
	}
	tokens := strings.FieldsFunc(plain.String(), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '@' && r != '$'
	})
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
		token = squeeze(token)
		if len([]rune(token)) == 1 {
			letters = append(letters, token)
		} else {
			spell()
		}
		out = append(out, word{text: token})
		if previous != "" {
			out = append(out, word{previous + token, true})
		}
		previous = token
	}
	spell()
	return out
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

func set(values ...string) map[string]bool {
	out := make(map[string]bool, len(values))
	for _, v := range values {
		out[v] = true
	}
	return out
}
