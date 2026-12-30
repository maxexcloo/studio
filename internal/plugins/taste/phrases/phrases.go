// Package phrases reads what a person's own words name: what they ask for or to leave out, what a prompt
// describes, and which words can teach something. It reads text alone.
package phrases

import (
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
)

// maxWords is how many words a learnt phrase holds; a longer one is a description, not a pattern.
const maxWords = 4

func set(words string) map[string]bool {
	out := map[string]bool{}
	for word := range strings.FieldsSeq(words) {
		out[word] = true
	}
	return out
}

var (
	determiners = set("a an the any some more all my your those these such extra so many much too other ever visible")
	// stops end a phrase.
	stops = set("in on at to from with for by near over under behind of and or nor but if when where while that which who is are was were be should please anymore again this time so because as instead than then next like unless until just also everywhere anywhere without no not")
	// meta words never belong to a phrase: they speak of the request rather than of a picture.
	meta = set(`i i'm you he she it its we they me him us them this that one ones thing things something anything everything nothing
		image images picture pictures photo photos video videos clip clips prompt prompts result results version versions model models
		background worries worry problem problems thanks thank need idea ideas reason doubt way longer matter rush hurry mind
		change changes changing alter altering losing make making use using add adding keep keeping try do doing go get let
		want sense wait stop same different better sure can could would will though lora loras lora's`)
	media = set("image images picture pictures photo photos video videos clip clips shot shots")
	// boilerplate marks a quality tag that says nothing of taste.
	boilerplate = set("quality lowres res resolution anatomy blurry blur artifact artifacts artefact artefacts deformed disfigured mutated mutation malformed ugly bad worst poorly error cropped jpeg masterpiece detailed 4k 8k hd uhd")
	// noise are generic photography and format words that say nothing of taste on their own.
	noise = set(`shot shots photograph photographs photography photo photos image images picture pictures full early late long short single
		look looks looking extreme contrast contrasts style styles input output resolution frame framed format view scene subject composition camera lens`)
	// limits are abstract bounds rather than anything a picture shows: "no taboos" asks for none.
	limits  = set("taboo taboos limit limits limitation limitations restriction restrictions rule rules filter filters boundaries censorship")
	actions = set(`add adding include including use using put putting show showing draw drawing give giving make making generate generating
		keep have having want like render rendering place placing need`)
	fillers = set("ever me him her them it to in there see seeing be")
)

// A cue leads into something asked for, or asked to be left out. Every cue matches whole words.
type cue struct {
	words string
	// verbs needs an action after the cue, so "don't add hats" counts and "don't worry" doesn't.
	verbs bool
	// lists lets commas and "and" carry on the cue, as in "remove the hat and scarf".
	lists bool
}

var avoidCues = []cue{{"don't", true, true}, {"dont", true, true}, {"do not", true, true}, {"never", true, true}, {"stop", true, true},
	{"get rid of", false, true}, {"take out", false, true}, {"leave out", false, true}, {"avoid", false, true}, {"avoiding", false, true},
	{"exclude", false, true}, {"excluding", false, true}, {"remove", false, true}, {"removing", false, true}, {"erase", false, true},
	{"delete", false, true}, {"i hate", false, true}, {"i dislike", false, true}, {"without", false, false}, {"no more", false, false}, {"no", false, false}}

var wantCues = []cue{{"i like", false, true}, {"i love", false, true}, {"i prefer", false, true}, {"i want", false, true}, {"i'd like", false, true},
	{"always", false, true}, {"add", false, true}, {"include", false, true}, {"use", false, false}, {"more", false, false},
	{"make it", false, false}, {"make them", false, false}, {"show me", false, false}, {"give me", false, false},
	{"images of", false, false}, {"image of", false, false}, {"pictures of", false, false}, {"picture of", false, false},
	{"photos of", false, false}, {"photo of", false, false}, {"videos of", false, false}, {"video of", false, false}}

// token splits text into words, commas and clause ends.
var token = regexp.MustCompile(`[\p{L}\p{N}]+(?:['\-][\p{L}\p{N}]+)*|,|[.!?;:\n()"]+`)

func tokens(text string) []string {
	return token.FindAllString(strings.ToLower(strings.ReplaceAll(text, "’", "'")), -1)
}

// phrase reads what a cue names from at on: its words without leading determiners, up to a stop
// word, and where reading ended. It is "" where the words name nothing a picture could show.
func phrase(list []string, at int) (string, int) {
	i := at
	for i < len(list) && determiners[list[i]] {
		i++
	}
	// "pictures of dogs" names dogs.
	if i+1 < len(list) && media[list[i]] && list[i+1] == "of" {
		for i += 2; i < len(list) && determiners[list[i]]; {
			i++
		}
	}
	start := i
	for i < len(list) && taste.IsWord(list[i]) && !stops[list[i]] {
		i++
	}
	words := list[start:i]
	if !slices.ContainsFunc(words, func(w string) bool { return !noise[w] && !limits[w] }) {
		return "", i
	}
	if len(words) == 0 || len(words) > maxWords || slices.ContainsFunc(words, func(w string) bool { return meta[w] }) {
		return "", i
	}
	text := strings.Join(words, " ")
	if len([]rune(text)) < 3 || len([]rune(text)) > MaxPhrase || strings.IndexFunc(text, unicode.IsLetter) < 0 {
		return "", i
	}
	return text, i
}

// named reads what the cues name in list, blanking what it read so nothing counts twice.
func named(list []string, cues []cue) []string {
	var out []string
	for i := 0; i < len(list); i++ {
		for _, c := range cues {
			lead := strings.Fields(c.words)
			if i+len(lead) > len(list) || !slices.Equal(list[i:i+len(lead)], lead) {
				continue
			}
			at := i + len(lead)
			// "No the red one" answers a question.
			if c.words == "no" && at < len(list) && determiners[list[at]] && !set("more any visible extra other")[list[at]] {
				continue
			}
			acted := false
			for at < len(list) && (actions[list[at]] || acted && fillers[list[at]] || determiners[list[at]]) {
				acted = acted || actions[list[at]]
				at++
			}
			if c.verbs && !acted {
				continue
			}
			for {
				text, end := phrase(list, at)
				if text != "" && !generic(text) && !slices.Contains(out, text) {
					out = append(out, text)
				}
				at = end
				if at+1 >= len(list) || text == "" {
					break
				}
				next := list[at]
				// "no text, logos or watermarks" lists three things; "no text, soft light" one.
				if next == "," && (slices.Contains(clause(list[at:]), "or") || slices.Contains([]string{"avoid", "exclude"}, c.words)) {
					if at++; list[at] == "or" || list[at] == "and" {
						at++
					}
					continue
				}
				if next == "or" || next == "nor" || next == "and" && c.lists {
					at++
					continue
				}
				break
			}
			for ; i < at && i < len(list); i++ {
				list[i] = "."
			}
			i--
			break
		}
	}
	return out
}

// clause is list up to its first clause end.
func clause(list []string) []string {
	for i, t := range list {
		if t != "," && !taste.IsWord(t) {
			return list[:i]
		}
	}
	return list
}

// Requested reads from a person's words what they ask to leave out and what they ask for.
func Requested(text string) (avoid, want []string) {
	list := tokens(radiance.Truncate(text, 4000))
	avoid = named(list, avoidCues)
	return avoid, named(list, wantCues)
}

// Described reads a prompt the person wrote: what it says to leave out, and the short descriptions
// it lists between commas. Learnt words already cover single ones.
func Described(prompt string) (avoid, want []string) {
	list := tokens(radiance.Truncate(prompt, 4000))
	avoid = named(list, avoidCues)
	for at := 0; at < len(list); at++ {
		if !taste.IsWord(list[at]) {
			continue
		}
		text, end := phrase(list, at)
		if text != "" && strings.Contains(text, " ") && (end == len(list) || !taste.IsWord(list[end])) && !generic(text) && !slices.Contains(want, text) {
			want = append(want, text)
		}
		for at = end; at < len(list) && taste.IsWord(list[at]); {
			at++
		}
	}
	return avoid, want
}

// BrowsedPhrases reads what a saved or hidden item outside Studio describes: multi-word phrases as
// Described reads them, plus standalone single-word tags or titles (outside prose sentences), since
// outside items have no gallery rows for Taste's word counter to score.
func BrowsedPhrases(prompt string) []string {
	list := tokens(radiance.Truncate(prompt, 4000))
	_ = named(list, avoidCues)
	var out []string
	for at := 0; at < len(list); at++ {
		if !taste.IsWord(list[at]) {
			continue
		}
		start := at
		text, end := phrase(list, at)
		bounded := (start == 0 || !taste.IsWord(list[start-1])) && (end == len(list) || !taste.IsWord(list[end]))
		if text != "" && (strings.Contains(text, " ") && (end == len(list) || !taste.IsWord(list[end])) || bounded) && !generic(text) && !slices.Contains(out, text) {
			out = append(out, text)
		}
		for at = end; at < len(list) && taste.IsWord(list[at]); {
			at++
		}
	}
	return out
}

var emphasis = regexp.MustCompile(`:\s*-?[\d.]+|[()\[\]{}<>]`)

// Unwanted reads a negative prompt's entries, less those usual holds and tags about quality.
func Unwanted(negative, usual string) []string {
	entries := func(text string) []string {
		var out []string
		for entry := range strings.FieldsFuncSeq(emphasis.ReplaceAllString(strings.ToLower(text), " "), func(r rune) bool { return r == ',' || r == ';' || r == '.' || r == '\n' }) {
			if words := strings.Fields(entry); len(words) > 0 {
				out = append(out, strings.Join(words, " "))
			}
		}
		return out
	}
	skip := entries(usual)
	var out []string
	for _, entry := range entries(negative) {
		if slices.Contains(skip, entry) || generic(entry) {
			continue
		}
		list := tokens(entry)
		if text, end := phrase(list, 0); text != "" && end == len(list) && !slices.Contains(out, text) {
			out = append(out, text)
		}
	}
	return out
}

func generic(text string) bool {
	return slices.ContainsFunc(tokens(text), func(w string) bool { return boilerplate[w] })
}

// Visual reports whether the phrase names something a picture can show, rather than only asking for
// variety or speaking of the request.
func Visual(phrase string) bool {
	list := tokens(phrase)
	return !slices.ContainsFunc(list, func(w string) bool { return meta[w] && !slices.Contains(Variety, w) }) &&
		slices.ContainsFunc(list, func(w string) bool { return !noise[w] && !slices.Contains(Variety, w) })
}

// MaxPhrase is how many characters a word, tag or phrase of a person's taste may hold.
const MaxPhrase = 80

// Variety are words asking for something new each time.
var Variety = []string{"adventurous", "different", "diverse", "eclectic", "experimental", "novel", "surprising", "unexpected", "unique", "varied", "variety"}
