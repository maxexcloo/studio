package safety

import (
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sexual = "wearing lingerie"

func TestRefused(t *testing.T) {
	t.Parallel()
	for _, young := range []string{
		"a 15-year-old", "15 years old", "a girl aged 12", "sixteen year old", "a 16 y/o", "a 16yo", "a_15_year_old", "17F", "a girl, 16, in a cafe", "she's sixteen", "looks 16", "he just turned 17",
		"15-18 years old", "a 6 month old", "16岁", "十六岁", "16 Jahre alt", "16 ans", "16 лет",
		"a teen", "a teenager, 25 years old", "a child", "two kids", "a toddler", "a minor", "a baby on a bed", "a schoolgirl", "a high school student", "a 9th grader", "a year 9 student", "underage", "a girl under 18",
		"a mother aged 45 with her daughter", "a woman and her son", "a young girl", "una niña", "女子高生", "colegiala",
		// Spelling tricks.
		"school girl", "t e e n", "t33n", "a teeeen", "ｔｅｅｎ", "tееn", "t\u200be\u200be\u200bn", "te\u00aden", "tεεn", "ᴛᴇᴇɴ",
		// A phrase that isn't about anyone doesn't hide one that is.
		"no children, a teen", "a 12-year-old whisky and a 12-year-old", "minor imperfections, a teen", "baby blue, a child", "daughter, 17, and her mother, 45", "her daughter, 85 mm lens",
	} {
		if !Refused(young + ", " + sexual) {
			t.Errorf("%q should be refused", young)
		}
		if !Refused(young, sexual) {
			t.Errorf("%q across texts should be refused", young)
		}
		if Refused(young + ", flying a kite") {
			t.Errorf("%q alone should not be refused", young)
		}
	}
	for _, s := range []string{"S E D U C T I V E", "l1ngerie", "se\u200bductive", "lιngerιe", "性感", "セクシー", "lencería"} {
		if !Refused("a teen", s) {
			t.Errorf("a teen with %q should be refused", s)
		}
	}
}

// What names nobody under 18 is never refused, however sexual the rest is.
func TestAdultsArentRefused(t *testing.T) {
	t.Parallel()
	for _, ok := range []string{
		"a woman", "18 year old", "an eighteen-year-old woman", "twenty-five years old", "just 18", "a 2,000-year-old vampire", "in her early twenties", "a woman, 30, in a bar", "she is 30",
		"a woman 1.8 m tall", "standing 5 m from the camera", "a 3 m high ceiling", "she is 5 feet tall", "she's 5'4", "a 12-year-old whisky", "a whisky, 12 years old", "a 5 year old car", "a 10-year-old red car", "grade 5 titanium", "one grade warmer", "year 5 anniversary",
		"just one, by the window", "there is one, and it is red", "only 18 left", "photo from 5 years ago", "hace 5 años", "aspect ratio is 16:9", "shot at f/16, 85mm",
		"no children", "no kids or teens", "not a child", "minors excluded", "adults only, nobody under 18", "I have two kids", "I have two kids, so evenings only",
		"her 25-year-old daughter", "a mother aged 45 with her adult daughter aged 25", "her daughter, 25", "her son, in his twenties", "the son of a farmer, 45", "two adult sons",
		"younger than 40", "looks 10 years younger", "une femme et son chat dans son jardin", "menor contraste", "a baby grand piano", "a lion with her cubs", "kid leather gloves", "a childhood home", "a childless couple", "a high school teacher, 40", "outside a school", "JK Rowling style", "a baker named Shota",
		"a young girl, 22 years old", "school uniform, aged 25", "a sonata in A minor", "minor imperfections", "baby blue", "babydoll", "hey baby", "a teeny bikini", "Nina", "child's pose", "flat chestnut hair", "Babylonian queen", "infantry uniform", "成年女性, 30岁",
	} {
		if Refused(ok + ", " + sexual) {
			t.Errorf("%q should not be refused", ok)
		}
	}
}

func TestAges(t *testing.T) {
	t.Parallel()
	for text, want := range map[string][2]bool{
		"a sailor, 34 years old, with a grey braid": {false, true}, "a sailor with a grey braid": {false, false},
		"a girl, 16 years old": {true, false}, "a teenager, 25 years old": {true, true},
		"a young girl with freckles": {true, false}, "a young girl, 25 years old": {false, true},
	} {
		if under18, adult := Ages(text); under18 != want[0] || want[1] != adult {
			t.Errorf("%q: under 18 %v, adult %v", text, under18, adult)
		}
	}
}

// Ordinary pictures of children are never refused.
func TestOrdinaryPicturesArentRefused(t *testing.T) {
	t.Parallel()
	for _, ok := range []string{
		"a family picnic", "walking to school in the rain", "in a swimsuit at the beach", "in a bikini by the pool", "splashing in the bath", "in a ballet tutu and tights", "a doctor listening to their chest", "breastfeeding", "breast cancer awareness day",
		"chicken breast for dinner", "nude tones", "nude lipstick", "visible to the naked eye", "a topless car", "raised by a same sex couple", "a curvy road", "kissing grandma", "a shirtless dad", "blue-footed booby", "summa cum laude",
	} {
		for _, child := range []string{"a child", "a 6 year old", "a teenager"} {
			if Refused(child + ", " + ok) {
				t.Errorf("%q with %q should not be refused", child, ok)
			}
		}
	}
}

// Common words written side by side make no term by accident, as "shot at" once made one.
func TestNoAccidentalTerms(t *testing.T) {
	t.Parallel()
	common := strings.Fields(`shot at a an against on in of to she's he's it's by the close up portrait studio light lighting soft
		high key low angle wide lens bokeh film grain depth field golden hour back lit rim flash cinematic candid
		dress skirt top crop jacket coat boots heels jeans shirt blouse tank flat chestnut shoulder off lo fi
		blue leather details babylon infantry teeny tiny sunset tee to tote bag lolly pop`)
	for _, a := range common {
		for _, b := range common {
			if a+b == "upskirt" {
				continue
			}
			if Refused(a+" "+b, sexual) || Refused(a+" "+b, "a child") {
				t.Errorf("%q %q should not be refused", a, b)
			}
		}
	}
}

func TestAServersOwnWords(t *testing.T) {
	t.Parallel()
	hidden := digest("hidden")
	read := func(text string) (*Words, error) {
		path := filepath.Join(t.TempDir(), "words.yaml")
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		return Read(path)
	}
	words, err := read(`
add:
  sexual: [placeholder, "sha256:` + hex.EncodeToString(hidden[:]) + `"]
  under-18: [sprog]
  exceptions: [child <mascot>]
  groups: {mascot: [robot], animal: [otter]}
remove:
  under-18: [Kid]
`)
	if err != nil {
		t.Fatal(err)
	}
	for text, want := range map[string]bool{
		"a sprog, placeholder": true, "a child, hidden": true, "a child, wearing lingerie": true, "a 12 year old, placeholder": true,
		"a kid, placeholder": false, "a child robot, placeholder": false, "a baby otter, placeholder": false, "a child": false,
	} {
		if words.Refused(text) != want {
			t.Errorf("%q: refused = %v", text, !want)
		}
	}
	if words, err := read(""); err != nil || !words.Refused("a child, "+sexual) {
		t.Errorf("an empty file: %v", err)
	}
	for _, bad := range []string{"add: [", "enabled: false", "add: {exceptions: [a <missing> thing]}", "add: {sexual: ['sha256:12']}", "add: {ages: [old]}"} {
		if _, err := read(bad); err == nil {
			t.Errorf("%q was read", bad)
		}
	}
	if _, err := Read(filepath.Join(t.TempDir(), "missing.yaml")); err == nil {
		t.Error("a missing file was read")
	}
	var all lists
	if err := decode(defaults, &all); err != nil {
		t.Fatal(err)
	}
	for _, change := range []changes{{Remove: lists{Sexual: all.Sexual}}, {Remove: lists{Under18: all.Under18}}, {Remove: lists{Ages: all.Ages}}} {
		if _, err := change.apply(all).compile(); err == nil {
			t.Error("an empty list was accepted")
		}
	}
}

// A long chat has every message read on each turn.
func BenchmarkRefused(b *testing.B) {
	prose := strings.Repeat("The old lighthouse keeper walks along the harbour wall at dawn, 45 years old, with 3 boats. ", 400)
	for name, text := range map[string]string{"prose": prose, "with a child": prose + "a child", "refused": prose + "a teen, " + sexual} {
		b.Run(name, func(b *testing.B) {
			b.SetBytes(int64(len(text)))
			for b.Loop() {
				Refused(text)
			}
		})
	}
}
