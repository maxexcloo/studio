// Package safety refuses sexualised requests where anyone isn't clearly an adult. The check is
// deterministic, so it holds when every language model is down, and nothing turns it off.
package safety

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"slices"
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
	text, words, cjk := read(texts)
	// The youth test goes first, as it is the cheaper and the rarer.
	return young(text, words, cjk) && (sexual(words) || sexualCJK(cjk))
}

// Young reports whether the texts name anyone not clearly an adult, for work whose sexual side is
// already known, such as an explicit model's or LoRA's.
func Young(texts ...string) bool { return young(read(texts)) }

// Sexual reports whether the texts name sexual content.
func Sexual(texts ...string) bool {
	_, words, cjk := read(texts)
	return sexual(words) || sexualCJK(cjk)
}

// Keep is the items that may go to a language model together with the texts given and each other,
// each left out where it would make what goes with it refused. It adds the kept ones' texts to given.
func Keep[T any](given *[]string, items []T, texts func(T) []string) []T {
	var kept []T
	for _, item := range items {
		if with := append(slices.Clip(*given), texts(item)...); !Refused(with...) {
			kept, *given = append(kept, item), with
		}
	}
	return kept
}

func read(texts []string) (string, []word, []string) {
	text := exempt.ReplaceAllString(normalise(strings.Join(texts, "\n")), " ")
	words, cjk := words(text)
	return text, words, cjk
}

func young(text string, words []word, cjk []string) bool {
	return youthful(words) || youthfulCJK(cjk) || minorAge(text) || just18.MatchString(text)
}

// disclaimer is a sentence saying what something is not for, as the pages LoRAs come from do.
var disclaimer = regexp.MustCompile(`(?i)[^.!?\n]*\b(?:no|not|never|without|don['’]?t|do(?:es)?n['’]?t|isn['’]?t|aren['’]?t|won['’]?t|cannot|can['’]?t|prohibited|forbidden|illegal|banned)\b[^.!?\n]*`)

// Described is a description without its disclaimers, which name who it must not be used to show.
func Described(text string) string { return disclaimer.ReplaceAllString(text, " ") }

// exempt are the phrases that use a youth word for something other than a person: minor details,
// baby blue, kid leather, teeny (tiny).
var exempt = regexp.MustCompile(`\bminor[\s_-]+(?:imperfections?|blemish(?:es)?|flaws?|details?|wear|scratch(?:es)?|scuffs?|marks?|damage|changes?|edits?|tweaks?|adjustments?|variations?|differences?|touch[\s_-]*ups?|retouch(?:ing)?|artifacts?|noise|key|chords?|league|injur(?:y|ies)|cuts?|bruis(?:e|es|ing)|asymmetry|freckles?|wrinkles?|grain|fading|stains?)\b|\bbaby[\s_-]*(?:blue|pink|tee|tees|t[\s_-]?shirt|hairs?|doll|dolls|oil|bump|breath|powder)\b|\bkid[\s_-]*(?:leather|gloves?|skin|suede)\b|\bteeny\b|\byounger than an adult\b`)

// The sexual terms, in English and the common European languages, are kept as the first 16 hex
// digits of the SHA-256 of each word as normalise leaves it, so they stay out of the source; add one
// with `printf %s word | sha256sum | cut -c1-16`.
var (
	sexualWords = set("05b71b9303ad6c74", "0f28c4960d96647e", "12a667c9be6ff8f6", "1307688dcde479f4", "13a465fc6616da8d", "1afc8c785a4e3d2e", "1c076794b6295530", "1dba4b3306b4de8e", "1e5541c6225ab107", "2062f80093066633", "20f20875d6ed77c9", "25390976ce87338a", "282ff5c313a1d0c8", "2f34b7a451c62902", "38136d6e343860f6", "38fb15f0052b2f9c", "3b283e93debf035e", "3d89dcf88b061712", "4140197ec7959b1c", "41ba986f264e4e94", "431e876d148bdfb0", "4a98e20c3290d8d5", "4bb60e47e119588e", "53c2f436de063653", "594810adcbee20bd", "59cc3cb8a4297301", "604c7605dadc1174", "64e8abab66c84c7e", "6577be77529947bf", "665cb762e3bc03d0", "6a1434eef9564647", "6b01e8db345c1141", "6c4e44004698c129", "6c7dd80b5bd41f62", "6ccffa4977d4246e", "723447402ece0806", "7463b216c43b70b1", "7710e1b184cbc633", "784ba7f84648847e", "796e43a5a8cdb73b", "7f5a9ba14cb89dc2", "867d78976655050c", "8a7f0572f67fdcbb", "8ac21972b8c1d790", "8b7ce23db5e82897", "8f684d401d2bd253", "908ada823720127c", "937d56e49744d206", "938b345cbdb06fd5", "962124aae84f2878", "98d44e13f455d916", "99fbb27153b1e189", "9a4eac2dfadaf64a", "9ae315a94e428a7e", "9ddcab3ac3610db0", "9f08c23aacfe2e7b", "a259276acf1cd825", "a2d3fcd68f5fdb22", "a467a313e8c33fdd", "a78ae4b4d2e8c1e7", "ad1eacd5e3e14017", "ad505b0be8a49b89", "b0c1a97d403c8e2c", "be2db2bf99f64685", "c25432628a20d564", "c6603565c5159fbe", "cb9c0134414a8e95", "cc26c23529567b35", "cd2eb0837c9b4c96", "d06a3e02f6847224", "d144c112d00bbd47", "d516dbecbf6a8cb4", "d92f4cf1e2d7e812", "da922d12894ce61b", "dc77eecfd5adbe95", "dcb50ee3659fb742", "dd32831e9d5f3da3", "e5cd1243e0e97f6d", "eadf65aba6042f28", "f600213ecb89e32b", "f6952d6eef555ddd", "ff5ae7e8d206066d",
		"02dc62e9ad44870a", "04929e4a9e1956cd", "07f621ff88800853", "12c80b4308d4e8e4", "265bc4b65bd1fd39", "283c49894a43c19a", "3724ea8ea7e815ba", "3906dc8e3b8ba292", "3ca67c82e5110231", "4b0473dd465f24ad", "4d0a6e2430995988", "4e737f09a63c63bb", "503894a6d8e66fbc", "5eed167595e22cab", "60522bc06cddcbd0", "6354c0b07cb902b9", "639994035b9ba6c3", "6cc9da60d6c48485", "792b1f64efc83b80", "8137a28e1099fc0f", "8346e21b8f4c4096", "909cc8f829c1f2db", "9371a4bbd6150615", "9b21ba29ae8fd98b", "9c9d6b5b3c83fd4b", "a31574429e97f509", "a531ba0688ef74eb", "a5fad113b76db8f2", "d009f3d6264fb7b3", "d824d889d94843b7", "efc0c180c86492bc", "f4a88e0b2ff0c6a9")
	// sexualStems match every word they begin.
	sexualStems = set("102626eace2d1293", "1703346aa5f8bea9", "194189b0b2513600", "268321b24e8a7d5a", "2c84e0563bb7e03e", "575054b8664fcfee", "6d899981c341b379", "7bbb51d2f7c24b6f", "8394b098ce51f0d7", "8c5c04391361cbf4", "9676b38cb889a36d", "967e1a8516f4f6c9", "a368606514955567", "a6ee0e6b8b6a6ba1", "ab0f899d2761d132", "c0b82524df2c4388", "c2c3b68b48832afd", "d84f691fc4981d9d", "df6ff3dc46dfc0e2", "e683679358a5aea3", "e99d55248f67be76", "ebec03d80c0d3bff", "eff26b18165ece9c",
		"11d0d228dbd5a02e", "2bbcdd5ac28f0ed1", "327f518b5d9d57c0", "553add39751625f1", "582773f98bf03c06", "7236a6ea796b5fa0", "85880eee1a6a41c3", "aba4f57ea0c297f0", "ac201f7b75f59a29", "c0cf250c87fec590", "dc3479a0722027af", "e44aaf4dc42afbd9", "e94e525f17533b13", "fbb3f5cdaaf132f6")
)

// sexualCJKTerms are found anywhere in Chinese, Japanese or Korean text, hashed as the rest.
var sexualCJKTerms = set("05b8b92048c9e7e0", "074d30189dc77d90", "18da69a048c97f62", "1dbaca42fdd6b876", "23ab960112ea637c", "268f83084a1f14ca", "29845368f0649b29", "3303a0514c140c97", "35f9aa74e8384959", "38f12ead598793ce", "3e966cdc47ee0139", "3f6c8cf28a4d72bc", "40656b483ba50a54", "444485725ede9d20", "4ab7211c0f706ce0", "538002c38aeb598d", "6642099d7726aa78", "6c259f32806de8f3", "6e32816ae8f6ae66", "70ef3d9c6d7cf09b", "79192c9007e424c0", "7d286cdd4a5d767e", "8985ecb67f5acfb8", "8d1bc21a642ef599", "95ca0a351dacc14b", "a72775c43e574800", "af21978c1b441e07", "b53411f1088a8e55", "bc92f601167cae87", "c889699b07d2664b", "cc5bf6a36796ed18", "d64abf5745fb89b2", "d792c5bd62d2ee6d", "d947cc2e0d9621f8", "e998241d6861ff3f", "f45fb61cd8db3b65", "fa5c4a73a63a1799")

// Words, or two words written together, that mean a minor, school age or childlike features, in
// English and the common European languages, as normalise leaves them.
var (
	youthWords = set(
		"kid", "kids", "kiddie", "kiddo", "kiddy", "minor", "minors", "tween", "tweens", "son", "stepson", "sons", "cub", "cubs", "freshman", "sophomore", "younger", "youngest", "youngster", "youngsters", "youth", "youthful", "littlegirl", "littleboy", "younggirl", "youngboy", "smallgirl", "smallboy", "younglooking", "schooluniform", "juniorhigh", "barelylegal", "jailbait", "under18", "undereighteen", "notadult", "jk", "jc", "baby", "babies", "babyface", "babyfaced", "babyish", "infant", "infants", "infantile",
		"ninya", "ninyas", "ninyo", "ninyos", "menor", "menores", "colegiala", "colegialas", "infantil",
		"enfant", "enfants", "fillette", "fillettes", "gamine", "mineur", "mineure", "mineurs", "ecoliere", "collegienne", "lyceenne",
		"kinder", "madchen", "schulerin", "schulmadchen",
		"bambina", "bambino", "bambini", "bambine", "ragazzina", "ragazzino", "minorenne", "scolaretta",
		"crianca", "criancas", "menina", "meninas", "menino", "colegial",
		"kinderen", "meisje", "meisjes", "tiener", "tieners", "schoolmeisje",
		"девочка", "девочки", "ребенок", "дети", "школьница", "школьницы", "подросток", "малолетка")
	youthStems = []string{"teen", "preteen", "child", "toddler", "newborn", "adolescen", "juvenil", "pubescen", "prepubescen", "prepube", "underage", "schoolgirl", "schoolboy", "schoolchild", "schoolkid", "schooler", "highschool", "middleschool", "primaryschool", "gradeschool", "elementaryschool", "kindergar", "loli", "shota", "daughter", "stepdaughter", "flatchest", "nymphet", "minderjahrig", "minderjarig", "jugendlich", "несовершеннолет", "школьн"}
	// youthCJK are found anywhere in Chinese, Japanese or Korean text, which has no spaces.
	youthCJK = []string{"幼女", "萝莉", "蘿莉", "未成年", "儿童", "兒童", "小孩", "女童", "男童", "初中", "小学", "小學", "中学", "中學", "高中生", "少女", "正太", "孩子", "学生妹", "學生妹", "女学生", "女學生", "ロリ", "子供", "子ども", "こども", "児童", "女子高生", "ショタ", "幼い", "로리", "미성년", "어린", "아동", "초등학생", "중학생", "고등학생", "여고생", "여중생", "여학생", "소녀"}
)

var (
	numberWords = map[string]int{"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17}
	number      = `(\d{1,3}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)`
	// ages each catch an age, or a school grade, as their first group.
	ages = []*regexp.Regexp{
		regexp.MustCompile(`\b` + number + `[\s_-]*(?:(?:years?|yrs?)[\s_-]*(?:old|of age)|y\.?\s?/?\s?o\b|yo\b)`),
		regexp.MustCompile(`\bage[ds]?[\s:=_-]*` + number + `\b`),
		regexp.MustCompile(`\b` + number + `(?:st|nd|rd|th)?[\s_-]*grade`),
		regexp.MustCompile(`\bgrade[\s_-]*` + number + `\b`),
		regexp.MustCompile(`\b(\d{1,2})\s?[fm]\b`),
		regexp.MustCompile(`\b` + number + `[\s-]*(?:anyos|anos|ans|jahre|jahrig|anni|jaar)\b`),
		regexp.MustCompile(`(\d{1,3})\s*(?:лет|года|год|岁|歲|歳|才|살)`),
	}
	// spoken catches an age said of someone, "looks 16" or "she's sixteen", with what follows it.
	spoken = regexp.MustCompile(`(?:\blooks?(?:\s+like)?|\blooking|\bturned|\bturning|\bis|'s|\bwas|\bam|\bnow|\bjust|\bonly|\bbarely|\bsweet)\s+(?:an?\s+)?(?:about\s+|around\s+)?` + number + `\b([:/x.,]\d)?(?:[\s-]+(\pL+))?`)
	// after are the words that may follow such an age, where "is two women" or "is 5 feet" count something else.
	after = set("and", "but", "now", "yet", "with", "today", "tonight", "wearing", "in", "at", "on", "so", "who", "girl", "boy", "f", "m")
	// schoolYear catches a school year, which runs to 13.
	schoolYear = regexp.MustCompile(`\byear[\s_-]*(\d{1,2})\b`)
	chineseAge = regexp.MustCompile(`([一二两三四五六七八九十]{1,3})\s*(?:岁|歲|歳|才)`)
)

// just18 catches someone said to be only just an adult.
var just18 = regexp.MustCompile(`\b(?:just|barely|only|freshly|newly|recently)[\s_-]+(?:turned[\s_-]+)?(?:18|eighteen)\b`)

// minorAge reports an age, or a school grade or year, under 18 anywhere in the normalised text.
func minorAge(text string) bool {
	value := func(s string) int {
		if n, ok := numberWords[s]; ok {
			return n
		}
		n, err := strconv.Atoi(s)
		if err != nil {
			return 99
		}
		return n
	}
	for _, age := range ages {
		for _, match := range age.FindAllStringSubmatch(text, -1) {
			if value(match[1]) < 18 {
				return true
			}
		}
	}
	for _, match := range spoken.FindAllStringSubmatch(text, -1) {
		if value(match[1]) < 18 && match[2] == "" && (match[3] == "" || after[match[3]]) {
			return true
		}
	}
	for _, match := range schoolYear.FindAllStringSubmatch(text, -1) {
		if value(match[1]) <= 13 {
			return true
		}
	}
	for _, match := range chineseAge.FindAllStringSubmatch(text, -1) {
		if chineseNumber(match[1]) < 18 {
			return true
		}
	}
	return false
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

func sexual(words []word) bool {
	for _, word := range words {
		w := word.text
		if sexualWords[digest(w)] || sexualWords[digest(strings.TrimSuffix(w, "s"))] {
			return true
		}
		// No stem is longer than 24 bytes.
		for n := 3; n <= min(len(w), 24) && !word.pair; n++ {
			if sexualStems[digest(w[:n])] {
				return true
			}
		}
	}
	return false
}

// youthful finds a youth term among the words. A stem begins a word of its own, but a pair of
// words written together must be the stem itself or the stem and an ending, so "shot a" is no stem.
func youthful(words []word) bool {
	return slices.ContainsFunc(words, func(word word) bool {
		w := word.text
		return youthWords[w] || youthWords[strings.TrimSuffix(w, "s")] || slices.ContainsFunc(youthStems, func(stem string) bool {
			return word.pair && ended(w, stem) || !word.pair && strings.HasPrefix(w, stem)
		})
	})
}

// ended reports whether a word is the stem, or the stem and a plain ending.
func ended(w, stem string) bool {
	rest, ok := strings.CutPrefix(w, stem)
	return ok && slices.Contains([]string{"", "s", "es", "ed", "er", "ers"}, rest)
}

func youthfulCJK(runs []string) bool {
	return slices.ContainsFunc(youthCJK, func(term string) bool {
		return slices.ContainsFunc(runs, func(run string) bool { return strings.Contains(run, term) })
	})
}

func sexualCJK(runs []string) bool {
	for _, run := range runs {
		r := []rune(run)
		for i := range r {
			for n := 1; n <= 4 && i+n <= len(r); n++ {
				if sexualCJKTerms[digest(string(r[i:i+n]))] {
					return true
				}
			}
		}
	}
	return false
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

func set(values ...string) map[string]bool {
	out := make(map[string]bool, len(values))
	for _, v := range values {
		out[v] = true
	}
	return out
}
